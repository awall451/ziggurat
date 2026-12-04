import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The folders are read when the modules load, so set them first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-mcpw-'));
const fleet = path.join(root, 'fleet', 'demo');
process.env.CONSOLE_CONFIG_DIR = path.join(root, 'config');
process.env.CONSOLE_DATA_DIR = path.join(root, 'data');
process.env.CONSOLE_NO_PULL = '1';
fs.mkdirSync(path.join(root, 'config'), { recursive: true });
fs.writeFileSync(path.join(root, 'config', 'projects.json'), JSON.stringify({ projects: [{ id: 'demo', name: 'Demo', pull: false, ssh: { alias: 'vm' }, paths: { fleet } }] }));

// `ssh` is replaced by a stub that records the remote command and answers
// with the exit code the test chose. Nothing here reaches a machine.
const fake = path.join(root, 'fakebin');
fs.mkdirSync(fake, { recursive: true });
fs.writeFileSync(path.join(fake, 'ssh'), `#!/bin/sh\ncat > /dev/null\nfor a; do last=$a; done\necho "$last" >> ${fake}/log\ncat ${fake}/stderr >&2\nexit $(cat ${fake}/code)\n`, { mode: 0o755 });
const vm = (code, stderr = '') => {
  fs.writeFileSync(path.join(fake, 'code'), String(code));
  fs.writeFileSync(path.join(fake, 'stderr'), stderr);
};
const calls = () => (fs.existsSync(path.join(fake, 'log')) ? fs.readFileSync(path.join(fake, 'log'), 'utf8').trim().split('\n') : []);

const api = await import('../src/lib/server/mcpapi.js');
const esc = await import('../src/lib/server/escalations.js');
const { readAudit } = await import('../src/lib/server/audit.js');

const user = { name: 'owner', via: 'mcp' };
const demo = () => api.team('demo');
const ASK = '20260101T110000Z-a-wider-scope';
const escFile = path.join(fleet, 'notes', 'agents', 'ESCALATIONS.md');
const keyOf = (title) => esc.escalationList(demo()).find((e) => e.title === title).key;
const status = async (p) => p.then(() => null, (e) => e.status);

beforeAll(() => {
  process.env.PATH = `${fake}:${process.env.PATH}`;
});
beforeEach(() => {
  for (const d of ['data', 'fleet']) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  fs.rmSync(path.join(fake, 'log'), { force: true });
  fs.mkdirSync(path.dirname(escFile), { recursive: true });
  fs.writeFileSync(escFile, '# ESCALATIONS\n\n## REQUEST: a clock\n\nIt drifts.\n\n## PROMOTE: the watchdog\n\nInstall it.\n');
  const out = path.join(root, 'data', 'feedback', 'demo', 'outbox');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, `${ASK}.md`), `Ziggurat-Ask: 1\nId: ${ASK}\nAsked: 2026-01-01T11:00:00Z\nDefault: Keep it\n---\nWiden the scope?\n`);
  vm(0);
});

describe('the MCP path can only prepare', () => {
  it('imports nothing that starts or schedules a run', () => {
    const src = fs.readFileSync(new URL('../src/lib/server/mcpapi.js', import.meta.url), 'utf8');
    const imports = src.split('\n').filter((l) => /^import /.test(l)).join('\n');
    expect(imports).not.toMatch(/controls\.js|focus\.js|schedule\.js|talk\.js|deploy\.js|publish\.js/);
    expect(imports).not.toMatch(/\b(startPlan|moveAt|runNow|runAt|chatSay|decide|sendOneshot|scheduleOneshot|rescheduleOneshot|startOneshot|deliver)\b/);
  });
});

describe('messages through the MCP path', () => {
  it('puts a note in the inbox and starts nothing', async () => {
    const out = await api.sendMessage(demo(), user, { text: '  The clock is fixed.  ' });
    expect(out).toMatchObject({ tier: 'note', delivered: true, error: null, inReplyTo: null });
    expect(calls()).toEqual([`sudo -n /opt/agent-kit/bin/agent-kit-inbox put ${out.id} note owner -`]);
    expect(api.waiting(demo()).messages).toMatchObject([{ id: out.id, text: 'The clock is fixed.\n', open: true }]);
    expect(readAudit('demo')[0]).toMatchObject({ action: 'message-send', via: 'mcp', user: 'owner', ok: true });
  });

  it('answers a question of the lead, which then no longer waits', async () => {
    expect(api.waiting(demo()).questions).toMatchObject([{ id: ASK, default: 'Keep it', open: true }]);
    const out = await api.sendMessage(demo(), user, { tier: 'priority', text: 'Yes, widen it.', inReplyTo: ASK });
    expect(calls()).toEqual([`sudo -n /opt/agent-kit/bin/agent-kit-inbox put ${out.id} priority owner ${ASK}`]);
    expect(api.waiting(demo()).questions).toEqual([]);
  });

  it('keeps a message the VM did not take, and says so', async () => {
    vm(255, 'ssh: connection lost');
    const out = await api.sendMessage(demo(), user, { text: 'Hello' });
    expect(out).toMatchObject({ delivered: false, error: 'ssh: connection lost' });
    expect(readAudit('demo')[0]).toMatchObject({ action: 'message-send', ok: false });
  });

  it('refuses what is not a message', async () => {
    expect(await status(api.sendMessage(demo(), user, { text: '   ' }))).toBe(400);
    expect(await status(api.sendMessage(demo(), user, { text: 'x', tier: 'oneshot' }))).toBe(400);
    expect(await status(api.sendMessage(demo(), user, { text: 'x', tier: 'nope' }))).toBe(400);
    expect(await status(api.sendMessage(demo(), user, { text: 'x', inReplyTo: '20260101T110000Z-a-not-asked' }))).toBe(400);
    expect(await status(api.sendMessage(demo(), user, { text: 'x', attachments: ['../../etc'] }))).toBe(400);
    expect(calls()).toEqual([]);
  });

  it('sends a file that was uploaded first', async () => {
    const att = api.attach(demo(), '../plan notes.md', Buffer.from('# plan'));
    expect(att.name).not.toMatch(/[/ ]/);
    const out = await api.sendMessage(demo(), user, { text: 'See the file', attachments: [att.token] });
    expect(api.waiting(demo()).messages[0]).toMatchObject({ id: out.id, attachments: [att.name] });
    expect(() => api.attach(demo(), 'empty.txt', Buffer.alloc(0))).toThrow();
  });
});

describe('escalations through the MCP path', () => {
  it('answers one: a note to the lead that names the entry, and the entry closes', async () => {
    const key = keyOf('REQUEST: a clock');
    const out = await api.escalation(demo(), user, key, { action: 'answer', text: 'Done at 21:40 UTC.' });
    expect(out).toMatchObject({ ok: true, delivered: true, key, action: 'answer' });
    expect(calls()).toEqual([`sudo -n /opt/agent-kit/bin/agent-kit-inbox put ${out.id} note owner -`]);
    expect(api.waiting(demo()).messages[0].text).toBe('About your escalation "REQUEST: a clock":\n\nDone at 21:40 UTC.\n');
    expect(api.waiting(demo()).escalations.map((e) => e.title)).toEqual(['PROMOTE: the watchdog']);
    expect(readAudit('demo')[0]).toMatchObject({ action: 'escalation-answer', via: 'mcp', ok: true });
  });

  it('says when the answer did not reach the VM (the entry is closed all the same)', async () => {
    vm(255, 'ssh: connection lost');
    const out = await api.escalation(demo(), user, keyOf('REQUEST: a clock'), { action: 'answer', text: 'Done.' });
    expect(out).toMatchObject({ ok: true, delivered: false, error: 'ssh: connection lost' });
    expect(api.waiting(demo()).escalations).toHaveLength(1);
  });

  it('dismisses and reopens with nothing sent', async () => {
    const key = keyOf('PROMOTE: the watchdog');
    await api.escalation(demo(), user, key, { action: 'dismiss' });
    expect(api.waiting(demo()).escalations.map((e) => e.title)).toEqual(['REQUEST: a clock']);
    expect(api.waiting(demo(), { all: true }).escalations[1].closed).toMatchObject({ how: 'dismissed', by: 'owner' });
    await api.escalation(demo(), user, key, { action: 'reopen' });
    expect(api.waiting(demo()).escalations).toHaveLength(2);
    expect(calls()).toEqual([]);
  });

  it('refuses an unknown entry, an empty answer and an unknown action', async () => {
    const key = keyOf('REQUEST: a clock');
    expect(await status(api.escalation(demo(), user, 'f'.repeat(16), { action: 'answer', text: 'x' }))).toBe(400);
    expect(await status(api.escalation(demo(), user, 'not-a-key', { action: 'dismiss' }))).toBe(400);
    expect(await status(api.escalation(demo(), user, key, { action: 'answer', text: ' ' }))).toBe(400);
    expect(await status(api.escalation(demo(), user, key, { action: 'resume' }))).toBe(400);
    expect(calls()).toEqual([]);
    expect(api.waiting(demo()).escalations).toHaveLength(2);
  });
});
