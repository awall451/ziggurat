import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The folders are read when the modules load, so set them first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-pd-'));
process.env.CONSOLE_CONFIG_DIR = path.join(root, 'config');
process.env.CONSOLE_DATA_DIR = path.join(root, 'data');
process.env.CONSOLE_NO_PULL = '1';
fs.mkdirSync(path.join(root, 'config'), { recursive: true });
fs.writeFileSync(
  path.join(root, 'config', 'projects.json'),
  JSON.stringify({ projects: [{ id: 'demo', name: 'Demo', pull: false, ssh: { alias: 'vm' }, paths: { fleet: path.join(root, 'fleet') } }] })
);
// Any ssh call fails the test run loudly: a prepared request must never reach a VM.
const fake = path.join(root, 'fakebin');
fs.mkdirSync(fake, { recursive: true });
fs.writeFileSync(path.join(fake, 'ssh'), `#!/bin/sh\necho called >> ${fake}/log\nexit 255\n`, { mode: 0o755 });
process.env.PATH = `${fake}:${process.env.PATH}`;
const sshCalls = () => fs.existsSync(path.join(fake, 'log'));

const pd = await import('../src/lib/server/plandrafts.js');
const fb = await import('../src/lib/server/feedback.js');
const api = await import('../src/lib/server/mcpapi.js');
const { readAudit } = await import('../src/lib/server/audit.js');
const { waitingParts } = await import('../src/lib/format.js');

const user = { name: 'owner', via: 'mcp' };
const demo = () => api.team('demo');
const soon = () => Math.floor(Date.now() / 1000) + 3600;

beforeEach(() => fs.rmSync(path.join(root, 'data'), { recursive: true, force: true }));

describe('prepared planning requests', () => {
  it('keeps the text, the cap, the time and the files, on the console only', () => {
    const a = fb.saveDraftAttachment(demo(), 'review.md', Buffer.from('# review'));
    const b = fb.saveDraftAttachment(demo(), 'review.md', Buffer.from('second'));
    const at = soon();
    const d = pd.createPlanDraft(demo(), user, { focus: '  Plan the trust boundary work.  ', maxProposals: 4, at, attachments: [a.token, b.token] });
    expect(d).toMatchObject({ focus: 'Plan the trust boundary work.', maxProposals: 4, at, by: 'owner', via: 'mcp' });
    expect(d.id).toMatch(pd.DRAFT_RE);
    expect(d.files.map((f) => f.name)).toEqual(['review.md', '2-review.md']);
    // The uploads moved into the draft: they no longer depend on the day an upload is kept.
    expect(() => fb.draftFiles(demo(), [a.token])).toThrow();
    expect(pd.listPlanDrafts(demo())).toHaveLength(1);
    expect(pd.planDraftCount(demo())).toBe(1);
    expect(readAudit('demo')[0]).toMatchObject({ action: 'plan-draft-add', via: 'mcp' });
    expect(sshCalls()).toBe(false);
  });

  it('refuses what the planning form would refuse', () => {
    const mk = (input) => () => pd.createPlanDraft(demo(), user, input);
    expect(mk({})).toThrow(/text or a file/);
    expect(mk({ focus: '   ' })).toThrow(/text or a file/);
    expect(mk({ focus: 'x'.repeat(8001) })).toThrow(/too long/);
    expect(mk({ focus: 'x', maxProposals: 9 })).toThrow(/1 to 8/);
    expect(mk({ focus: 'x', maxProposals: 2.5 })).toThrow(/1 to 8/);
    expect(mk({ focus: 'x', at: Math.floor(Date.now() / 1000) - 10 })).toThrow(/next 30 days/);
    expect(mk({ focus: 'x', at: Math.floor(Date.now() / 1000) + 40 * 86400 })).toThrow(/next 30 days/);
    expect(mk({ focus: 'x', at: 'tomorrow' })).toThrow(/next 30 days/);
    expect(mk({ focus: 'x', attachments: ['../../etc'] })).toThrow();
    expect(mk({ focus: 'x', attachments: ['a'.repeat(24)] })).toThrow();
    expect(pd.listPlanDrafts(demo())).toEqual([]);
  });

  it('holds at most ten per team', () => {
    for (let i = 0; i < pd.MAX_PLAN_DRAFTS; i++) pd.createPlanDraft(demo(), user, { focus: `plan ${i}` });
    expect(() => pd.createPlanDraft(demo(), user, { focus: 'one more' })).toThrow(/delete some first/);
  });

  it('opens in the form with its files as fresh uploads, and stays until it is started or deleted', () => {
    const a = fb.saveDraftAttachment(demo(), 'review.md', Buffer.from('# review'));
    const d = pd.createPlanDraft(demo(), user, { focus: 'Plan it', maxProposals: 3, at: soon(), attachments: [a.token] });
    const open = pd.openPlanDraft(demo(), d.id);
    expect(open).toMatchObject({ id: d.id, focus: 'Plan it', maxProposals: 3, at: d.at, missing: 0 });
    const got = fb.draftFiles(demo(), open.files.map((f) => f.token));
    expect(got).toMatchObject([{ name: 'review.md', size: 8 }]);
    expect(fs.readFileSync(got[0].path, 'utf8')).toBe('# review');
    // Opening twice works (the owner closed the page in between).
    expect(pd.openPlanDraft(demo(), d.id).files).toHaveLength(1);
    expect(pd.listPlanDrafts(demo())).toHaveLength(1);
    pd.deletePlanDraft(demo(), { name: 'owner' }, d.id, 'started');
    expect(pd.listPlanDrafts(demo())).toEqual([]);
    expect(readAudit('demo')[0]).toMatchObject({ action: 'plan-draft-remove', args: { id: d.id, why: 'started' } });
    expect(() => pd.openPlanDraft(demo(), d.id)).toThrow(/No such/);
    expect(sshCalls()).toBe(false);
  });

  it('drops a suggested time that has passed, and says when a file is gone', () => {
    const a = fb.saveDraftAttachment(demo(), 'review.md', Buffer.from('# review'));
    const d = pd.createPlanDraft(demo(), user, { focus: 'Plan it', at: soon(), attachments: [a.token] });
    const dir = path.join(root, 'data', 'backlog', 'demo', 'drafts', d.id);
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'draft.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'draft.json'), JSON.stringify({ ...json, at: Math.floor(Date.now() / 1000) - 100 }));
    fs.rmSync(path.join(dir, 'att', 'review.md'));
    expect(pd.openPlanDraft(demo(), d.id)).toMatchObject({ at: null, files: [], missing: 1 });
  });

  it('takes no id that is not its own', () => {
    for (const id of ['', '..', '../plans', '20260101T000000Z-p-abcdef', 'x'.repeat(200)]) {
      expect(() => pd.openPlanDraft(demo(), id), id).toThrow(/No such/);
      expect(() => pd.deletePlanDraft(demo(), user, id), id).toThrow(/No such/);
    }
  });

  it('shows on the Planning tab count and in what waits on the owner', () => {
    expect(waitingParts({ planDrafts: 2, chat: 1 })).toMatchObject({ total: 3, backlog: 3, inbox: 0, text: '1 planning chat answer · 2 planning requests to start' });
    expect(waitingParts({ planDrafts: 1 }).text).toBe('1 planning request to start');
  });
});

describe('prepared requests through the MCP path', () => {
  it('creates one from ISO time, lists it under planning and deletes it', async () => {
    const iso = new Date((soon() + 60) * 1000).toISOString();
    const out = api.planDraftCreate(demo(), user, { focus: 'Plan the next two weeks', maxProposals: 5, at: iso });
    expect(out).toMatchObject({ focus: 'Plan the next two weeks', maxProposals: 5, started: false, open: '/p/demo/backlog' });
    expect(Date.parse(out.at)).toBe(Math.round(Date.parse(iso) / 1000) * 1000);
    expect(api.planning(demo()).drafts).toMatchObject([{ id: out.id, focus: 'Plan the next two weeks' }]);
    expect((await api.teams()).teams[0].waiting.planDrafts).toBe(1);
    expect(api.planDraftDelete(demo(), user, out.id)).toEqual({ ok: true });
    expect(api.planning(demo()).drafts).toEqual([]);
  }, 20000);

  it('answers 400 for a bad request', () => {
    for (const fn of [() => api.planDraftCreate(demo(), user, {}), () => api.planDraftCreate(demo(), user, { focus: 'x', at: 'not a time' }), () => api.planDraftDelete(demo(), user, 'nope')]) {
      try {
        fn();
        expect.unreachable();
      } catch (e) {
        expect(e.status).toBe(400);
      }
    }
  });
});
