import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The folders are read when the modules load, so set them first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-mcp-'));
const configDir = path.join(root, 'config');
const fleet = path.join(root, 'fleet', 'demo');
process.env.CONSOLE_CONFIG_DIR = configDir;
process.env.CONSOLE_DATA_DIR = path.join(root, 'data');
process.env.CONSOLE_NO_PULL = '1';
delete process.env.CONSOLE_MCP_TOKEN_FILE;
fs.mkdirSync(configDir, { recursive: true });
// `pull: false` and an ssh alias that does not exist: nothing here reaches a machine.
fs.writeFileSync(
  path.join(configDir, 'projects.json'),
  JSON.stringify({
    projects: [
      { id: 'demo', name: 'Demo', pull: false, ssh: { alias: 'zc-test-no-such-host' }, paths: { fleet } },
      { id: 'old', name: 'Old', hidden: true, pull: false, ssh: { alias: 'zc-test-no-such-host-2' }, paths: { fleet: path.join(root, 'fleet', 'old') } }
    ]
  })
);
const { isMcpPath, mcpUser } = await import('../src/lib/server/user.js');
const api = await import('../src/lib/server/mcpapi.js');
const { audit, readAudit } = await import('../src/lib/server/audit.js');

const tokenFile = path.join(configDir, 'mcp-token');
const TOKEN = 'a'.repeat(64);
const req = (auth) => new Request('http://console.test/api/mcp/teams', { headers: auth == null ? {} : { authorization: auth } });

const agents = path.join(fleet, 'notes', 'agents');
function seed() {
  fs.rmSync(path.join(root, 'fleet'), { recursive: true, force: true });
  fs.mkdirSync(path.join(agents, 'issues'), { recursive: true });
  fs.mkdirSync(path.join(fleet, 'notes', 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(agents, 'STATE.md'), '# State\n\nM1 done.\n');
  fs.writeFileSync(path.join(agents, 'JOURNAL.md'), '# Journal\n\ncycle 3: merged two branches\n');
  fs.writeFileSync(
    path.join(agents, 'ESCALATIONS.md'),
    '# ESCALATIONS\n\n## REQUEST: a clock that is right\n\nThe clock drifts.\n\n## PROMOTE: the watchdog\n\nInstall it.\n\n## An old one\n\nResolved: 2026-01-02, the owner said yes.\n'
  );
  fs.writeFileSync(path.join(fleet, 'notes', 'decisions', '0001-first.md'), '# Decision 1\n\nWe chose A.\n');
  const line = (start, extra = {}) =>
    JSON.stringify({ start, end: start.replace(':00:00', ':30:00'), secs: 1800, rc: 0, cost_usd: 2.5, turns: 12, session: 's', counted: true, summary: 'Did a thing.', ...extra });
  fs.writeFileSync(
    path.join(fleet, 'cycles.jsonl'),
    [line('2026-01-01T10:00:00+00:00'), line('2026-01-02T10:00:00+00:00', { kind: 'chat' }), line('2026-01-03T10:00:00+00:00', { summary: 'x'.repeat(5000) })].join('\n') + '\n'
  );
}

describe('who may call the MCP path', () => {
  beforeEach(() => fs.rmSync(tokenFile, { force: true }));

  it('knows its own paths and no others', () => {
    expect(isMcpPath('/api/mcp/teams')).toBe(true);
    expect(isMcpPath('/api/mcp')).toBe(true);
    expect(isMcpPath('/api/mcpx')).toBe(false);
    expect(isMcpPath('/api/projects')).toBe(false);
    expect(isMcpPath('/p/demo/api/mcp/teams')).toBe(false);
  });

  it('is off without a token file', () => {
    expect(mcpUser(req(`Bearer ${TOKEN}`))).toEqual({ off: true });
  });

  it('is off when others can read the file, or the token is too short', () => {
    fs.writeFileSync(tokenFile, TOKEN, { mode: 0o644 });
    fs.chmodSync(tokenFile, 0o644);
    expect(mcpUser(req(`Bearer ${TOKEN}`))).toEqual({ off: true });
    fs.rmSync(tokenFile);
    fs.writeFileSync(tokenFile, 'short', { mode: 0o600 });
    expect(mcpUser(req('Bearer short'))).toEqual({ off: true });
  });

  it('is off when the token file is a link', () => {
    const real = path.join(root, 'elsewhere');
    fs.writeFileSync(real, TOKEN, { mode: 0o600 });
    fs.symlinkSync(real, tokenFile);
    expect(mcpUser(req(`Bearer ${TOKEN}`))).toEqual({ off: true });
  });

  it('takes the right token and refuses everything else', () => {
    fs.writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
    expect(mcpUser(req(`Bearer ${TOKEN}`))).toEqual({ name: 'owner', via: 'mcp' });
    expect(mcpUser(req(null))).toBe(null);
    expect(mcpUser(req(''))).toBe(null);
    expect(mcpUser(req(TOKEN))).toBe(null);
    expect(mcpUser(req(`Basic ${TOKEN}`))).toBe(null);
    expect(mcpUser(req(`Bearer ${'a'.repeat(63)}`))).toBe(null);
    expect(mcpUser(req(`Bearer ${'a'.repeat(63)}b`))).toBe(null);
    expect(mcpUser(req(`Bearer ${TOKEN} extra`))).toBe(null);
  });

  it('marks its rows in the audit log, and only its own', () => {
    audit({ name: 'owner', via: 'mcp' }, 'demo', 'test-mcp');
    audit({ name: 'owner', via: 'proxy' }, 'demo', 'test-page');
    const rows = readAudit('demo');
    expect(rows.find((r) => r.action === 'test-mcp').via).toBe('mcp');
    expect('via' in rows.find((r) => r.action === 'test-page')).toBe(false);
  });
});

describe('what the MCP path reads', () => {
  beforeEach(seed);
  const demo = () => api.team('demo');

  it('answers 404 for a team that is not there', () => {
    expect(() => api.team('nope')).toThrow(/No such team/);
    expect(() => api.team('../demo')).toThrow(/No such team/);
    try {
      api.team('nope');
    } catch (e) {
      expect(e.status).toBe(404);
    }
  });

  it('lists the teams with what waits on the owner', async () => {
    const out = await api.teams();
    expect(out.teams.map((t) => t.id)).toEqual(['demo']);
    const t = out.teams[0];
    expect(t.waiting).toEqual({ focusPaused: 0, escalations: 2, questions: 0, messages: 0, issues: 0, planDrafts: 0 });
    expect(t.lastCycle.start).toBe('2026-01-03T10:00:00+00:00');
    expect(t.lastCycle.summary.length).toBeLessThanOrEqual(601);
    expect(typeof t.state).toBe('string');
    expect((await api.teams({ hidden: true })).teams.map((x) => x.id)).toEqual(['demo', 'old']);
  }, 20000);

  it('gives the open escalations in full, and the settled ones on request', () => {
    const open = api.waiting(demo());
    expect(open.escalations.map((e) => e.title)).toEqual(['REQUEST: a clock that is right', 'PROMOTE: the watchdog']);
    expect(open.escalations[0].body).toBe('The clock drifts.');
    expect(open.escalations[0].key).toMatch(/^[a-f0-9]{16}$/);
    expect(open.escalationsClosed).toBe(1);
    expect(open.questions).toEqual([]);
    expect(open.messages).toEqual([]);
    const all = api.waiting(demo(), { all: true });
    expect(all.escalations).toHaveLength(3);
    expect(all.escalations[2].closed).toEqual({ how: 'resolved' });
  });

  it('says a focus paused while the team is blocked on the owner', () => {
    // No status yet (nothing here reaches a machine): no paused focus.
    expect(api.waiting(demo()).focus).toBeNull();
    expect(api.focusWaiting(null)).toBeNull();
    expect(api.focusWaiting({ focus: { on: { since: 1795400000, blocked: null } } })).toBeNull();
    const f = api.focusWaiting({ focus: { on: { since: 1795400000, blocked: { since: 1795401000, reason: 'waiting for a test on the device' } } } });
    expect(f).toMatchObject({ pausedSince: new Date(1795401000 * 1000).toISOString(), reason: 'waiting for a test on the device' });
    expect(f.how).toMatch(/sends the team a message/);
    // An older kit: no kind, no line on what the owner does.
    expect(f).toMatchObject({ kind: 'owner', toCarryOn: '' });
    const idle = api.focusWaiting({ focus: { on: { since: 1795400000, blocked: { since: 1795401000, kind: 'idle', reason: 'all done', how: 'send what is next' } } } });
    expect(idle).toMatchObject({ kind: 'idle', reason: 'all done', toCarryOn: 'send what is next' });
  });

  it('gives the notes index and one note', () => {
    const index = api.teamNotes(demo());
    expect(index.short.state).toEqual({ path: 'agents/STATE.md', chars: 18 });
    expect(index.files).toEqual(['decisions/0001-first.md']);
    expect(api.teamNotes(demo(), 'state').text).toContain('M1 done.');
    expect(api.teamNotes(demo(), 'journal').text).toContain('cycle 3');
    expect(api.teamNotes(demo(), 'decisions/0001-first.md').text).toContain('We chose A.');
  });

  it('refuses a note outside the notes folder', () => {
    fs.writeFileSync(path.join(fleet, 'secret.md'), 'no');
    fs.writeFileSync(path.join(fleet, 'notes', 'plain.txt'), 'no');
    for (const rel of ['../secret.md', '/etc/passwd', 'agents/../../secret.md', 'plain.txt', 'nope.md']) {
      expect(() => api.teamNotes(demo(), rel), rel).toThrow(/No such note/);
    }
    fs.symlinkSync(path.join(fleet, 'secret.md'), path.join(fleet, 'notes', 'link.md'));
    expect(() => api.teamNotes(demo(), 'link.md')).toThrow(/No such note/);
  });

  it('gives the last cycles, newest first, without chat turns unless asked', () => {
    const out = api.cycles(demo());
    expect(out.cycles.map((c) => c.start)).toEqual(['2026-01-03T10:00:00+00:00', '2026-01-01T10:00:00+00:00']);
    expect(out.cycles[0]).toMatchObject({ minutes: 30, costUsd: 2.5, turns: 12, outcome: 'done' });
    expect(out.cycles[0].summary.length).toBe(1501);
    expect(api.cycles(demo(), { limit: 1 }).cycles).toHaveLength(1);
    expect(api.cycles(demo(), { chats: true }).cycles).toHaveLength(3);
    expect(api.cycles(demo(), { limit: 'x' }).cycles).toHaveLength(2);
  });

  it('gives an empty planning view for a team that never planned', () => {
    const out = api.planning(demo());
    expect(out.plans).toEqual([]);
    expect(out.jobs).toEqual([]);
  });

  it('does not pull a team whose pulling is off', async () => {
    const out = await api.pullNow(demo());
    expect(out.skipped).toMatch(/off/);
  });

  it('writes nothing while reading', async () => {
    const snap = () =>
      fs
        .readdirSync(root, { recursive: true })
        .filter((f) => !String(f).startsWith('config'))
        .sort()
        .join('\n');
    const before = snap();
    api.waiting(demo(), { all: true });
    api.teamNotes(demo());
    api.cycles(demo());
    api.planning(demo());
    expect(snap()).toBe(before);
  });
});
