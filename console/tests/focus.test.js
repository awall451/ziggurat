import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Focus mode (#93, kit 0.27).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-focus-'));
process.env.CONSOLE_DATA_DIR = root;
process.env.CONSOLE_CONFIG_DIR = root;
const fleet = (id) => {
  const d = path.join(root, 'fleet', id);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
fs.writeFileSync(
  path.join(root, 'projects.json'),
  JSON.stringify({
    projects: ['alpha', 'beta', 'gamma'].map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), ssh: { alias: `${id}.invalid` }, paths: { fleet: fleet(id) } }))
  })
);

const calls = [];
let refuse = new Set(); // "<project> <sub>" the kit refuses
const statuses = {};
vi.mock('../src/lib/server/ssh.js', async (orig) => ({
  ...(await orig()),
  kit: vi.fn(async (project, script, argv) => {
    calls.push([project.id, script, ...argv]);
    return refuse.has(`${project.id} ${argv[0]}`) ? { code: 2, stdout: '', stderr: `agent-kit-focus: no ${argv[0]} here` } : { code: 0, stdout: 'ok', stderr: '' };
  })
}));
vi.mock('../src/lib/server/live.js', async (orig) => {
  const real = await orig();
  return { ...real, getStatus: vi.fn(async (p) => statuses[p.id]), peekStatus: vi.fn((id) => statuses[id]), invalidateStatus: vi.fn() };
});

const { focusOf } = await import('../src/lib/server/live.js');
const focus = await import('../src/lib/server/focus.js');
const { getProject } = await import('../src/lib/server/config.js');

const up = (o = {}) => ({ reachable: true, state: 'idle', kitVersion: '0.27.0', focus: { on: null, paused: null, ended: null }, ...o });
const user = { name: 'owner' };

const pausesFile = path.join(root, 'focus-pauses.json');
const wants = () => (fs.existsSync(pausesFile) ? JSON.parse(fs.readFileSync(pausesFile, 'utf8')) : {});
const on = (o = {}) => ({ focus: { on: { since: 1, perDay: 6, done: 0, ...o }, paused: null, ended: null } });
const pausedFor = (id, until = 1) => ({ focus: { on: null, paused: { since: 1, until, for: id }, ended: null } });

beforeEach(() => {
  fs.rmSync(pausesFile, { force: true });
  calls.length = 0;
  refuse = new Set();
  statuses.alpha = up();
  statuses.beta = up();
  statuses.gamma = up();
  focus._resetReconcile();
});

describe('what the VM says about focus', () => {
  it('reads focus, pause and how the last one ended; keeps only what it knows', () => {
    expect(focusOf('{"focus":{"since":1795400000,"until":null,"cycles":4,"perDay":12,"done":1},"paused":null,"ended":null}').on).toEqual({ since: 1795400000, until: null, cycles: 4, perDay: 12, done: 1, hold: null, blocked: null });
    expect(focusOf('{"focus":null,"paused":{"since":1,"until":1795400000,"for":"alpha"},"ended":{"at":1795300000,"reason":"its time has come<script>"}}')).toMatchObject({
      on: null,
      paused: { until: 1795400000, for: 'alpha' },
      ended: { at: 1795300000, reason: 'its time has comescript' }
    });
    expect(focusOf('{"paused":{"until":1795400000,"for":"../x"}}').paused).toBeNull();
    // A planned job goes first (kit 0.28).
    expect(focusOf('{"focus":{"since":1,"perDay":6},"hold":{"id":"20261123T223454Z-o-4fabf3","at":1795489200}}').on.hold).toEqual({ id: '20261123T223454Z-o-4fabf3', at: 1795489200, kind: 'job' });
    expect(focusOf('{"focus":{"since":1,"perDay":6},"hold":{"id":"x; rm","at":1795489200}}').on.hold).toBeNull();
    expect(focusOf('')).toBeNull();
  });
});

describe('a focus paused while blocked on the owner (kit 0.37)', () => {
  it('is read with its reason, cleaned', () => {
    const f = focusOf('{"focus":{"since":1795400000,"until":null,"cycles":null,"perDay":12,"done":3,"blocked":{"since":1795401000,"reason":"your approval of check-x <b>"}},"paused":null,"ended":null}');
    // An older kit says no kind and no "how": the team waits on the owner.
    expect(f.on.blocked).toEqual({ since: 1795401000, kind: 'owner', reason: 'your approval of check-x b', how: '' });
  });

  it('is read with its kind and what the owner does (kit 0.39)', () => {
    const one = (b) => focusOf(JSON.stringify({ focus: { since: 1, perDay: 2, blocked: { since: 1795401000, ...b } } })).on.blocked;
    expect(one({ kind: 'owner', reason: 'build 12 tested on the device', how: 'install it; play level 1 <b>' })).toEqual({ since: 1795401000, kind: 'owner', reason: 'build 12 tested on the device', how: 'install it; play level 1 b' });
    expect(one({ kind: 'idle', reason: 'all done' }).kind).toBe('idle');
    expect(one({ kind: 'no-progress', reason: 'x' }).kind).toBe('no-progress');
    expect(one({ kind: 'failed', reason: 'x' }).kind).toBe('failed');
    expect(one({ kind: 'something else', reason: 'x' }).kind).toBe('owner');
    expect(focusOf('{"focus":{"since":1,"perDay":2,"blocked":{"since":"x"}}}').on.blocked).toBeNull();
  });

  it('resume asks the VM to carry on', async () => {
    const out = await focus.resumeFocus(user, getProject('alpha'));
    expect(calls).toEqual([['alpha', 'agent-kit-focus', 'resume']]);
    expect(out.detail).toMatch(/carries on/);
    refuse.add('alpha resume');
    await expect(focus.resumeFocus(user, getProject('alpha'))).rejects.toThrow(/no resume here/);
  });
});

describe('focus arguments', () => {
  const now = 1_795_000_000;
  it('take one end and the cycles a day', () => {
    expect(focus.focusArgs({ mode: 'until', until: now + 3600, perDay: 12 }, now)).toEqual(['set', '--until', String(now + 3600), '--per-day', '12']);
    expect(focus.focusArgs({ mode: 'cycles', cycles: 5, perDay: 12 }, now)).toEqual(['set', '--cycles', '5', '--per-day', '12']);
    expect(focus.focusArgs({ mode: 'open', perDay: 3 }, now)).toEqual(['set', '--open', '--per-day', '3']);
  });
  it('refuse what is out of range', () => {
    expect(() => focus.focusArgs({ mode: 'until', until: now - 10, perDay: 12 }, now)).toThrow(/between a minute and 31 days/);
    expect(() => focus.focusArgs({ mode: 'cycles', cycles: 0, perDay: 12 }, now)).toThrow(/Cycles: 1 to 500/);
    expect(() => focus.focusArgs({ mode: 'open', perDay: 0 }, now)).toThrow(/Cycles a day/);
    expect(() => focus.focusArgs({ mode: 'soon', perDay: 3 }, now)).toThrow(/Say when the focus ends/);
  });
});

describe('the estimate', () => {
  it('counts cycles back to back, their cost and the five-hour windows', () => {
    const typical = { secs: 2700, costUsd: 4, n: 10 }; // 45 min + 15 between: 24 a day back to back
    const e = focus.focusEstimate({ mode: 'until', until: 1_795_000_000 + 2 * 86_400, perDay: 12 }, typical, 1_795_000_000);
    expect(e).toMatchObject({ cycles: 24, costUsd: 96, windows: 5, limitedByLength: false });
    expect(focus.focusEstimate({ mode: 'open', perDay: 100 }, typical).limitedByLength).toBe(true);
    expect(focus.focusEstimate({ mode: 'cycles', cycles: 3, perDay: 6 }, null)).toMatchObject({ cycles: 3, costUsd: null, hours: 3 });
  });
});

describe('starting and stopping a focus', () => {
  it('sets the focus, then pauses the others until its end', async () => {
    const until = Math.round(Date.now() / 1000) + 7200;
    const out = await focus.startFocus(user, getProject('alpha'), { mode: 'until', until, perDay: 12, pauseOthers: true });
    expect(calls).toEqual([
      ['alpha', 'agent-kit-focus', 'set', '--until', String(until), '--per-day', '12'],
      ['beta', 'agent-kit-focus', 'pause', '--until', String(until), '--for', 'alpha'],
      ['gamma', 'agent-kit-focus', 'pause', '--until', String(until), '--for', 'alpha']
    ]);
    expect(out.paused).toEqual(['Beta', 'Gamma']);
  });

  it('pauses open-ended for a focus by cycles, and says which team it could not pause', async () => {
    statuses.gamma = up({ kitVersion: '0.26.0' });
    const out = await focus.startFocus(user, getProject('alpha'), { mode: 'cycles', cycles: 4, perDay: 12, pauseOthers: true });
    expect(calls[1]).toEqual(['beta', 'agent-kit-focus', 'pause', '--open', '--for', 'alpha']);
    expect(out.notPaused).toEqual([{ name: 'Gamma', why: 'kit 0.26.0, needs 0.27.0' }]);
    expect(out.detail).toMatch(/Not paused: Gamma/);
  });

  it('keeps the others as they are unless asked', async () => {
    await focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6, pauseOthers: false });
    expect(calls).toHaveLength(1);
  });

  it('only on kit 0.27, and not twice on one team', async () => {
    statuses.alpha = up({ kitVersion: '0.26.0' });
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6 })).rejects.toThrow(/needs kit 0\.27\.0/);
    statuses.alpha = up(on());
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6 })).rejects.toThrow(/Alpha is in focus already/);
    expect(calls).toHaveLength(0);
  });

  it('passes the VM refusal on and pauses nobody', async () => {
    refuse.add('alpha set');
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6, pauseOthers: true })).rejects.toThrow('no set here');
    expect(calls).toHaveLength(1);
  });

  it('a halted team is resumed first, only when the owner asked (#113)', async () => {
    statuses.alpha = up({ control: 'run oneshot 20261130T181606Z-o-b7c139 2026-11-30T18:14:59+00:00', timerEnabled: false });
    expect(focus.focusView().find((t) => t.id === 'alpha').halted).toBe(true);
    expect(focus.focusView().find((t) => t.id === 'beta').halted).toBe(false);
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 12 })).rejects.toThrow(/halted: resume it/);
    expect(calls).toEqual([]);
    const out = await focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 12, resume: true });
    expect(calls).toEqual([
      ['alpha', 'agent-kit-resume'],
      ['alpha', 'agent-kit-focus', 'set', '--open', '--per-day', '12']
    ]);
    expect(out.detail).toMatch(/Alpha is resumed and is in focus/);
  });

  it('a resume the VM refuses starts no focus', async () => {
    statuses.alpha = up({ control: 'stop owner halt 2026-11-30T10:00:00+00:00', timerEnabled: false });
    refuse.add('alpha undefined'); // agent-kit-resume takes no arguments
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 12, resume: true })).rejects.toThrow(/Could not resume Alpha/);
    expect(calls).toEqual([['alpha', 'agent-kit-resume']]);
  });

  it('stopping ends the focus and the pauses made for it', async () => {
    statuses.beta = up({ focus: { on: null, paused: { until: 1, for: 'alpha' }, ended: null } });
    const out = await focus.stopFocus(user, getProject('alpha'));
    expect(calls).toEqual([
      ['alpha', 'agent-kit-focus', 'clear', 'owner'],
      ['beta', 'agent-kit-focus', 'unpause']
    ]);
    expect(out.detail).toMatch(/Beta run on their schedules again/);
  });
});

describe('pauses whose focus has ended', () => {
  it('are ended once the focused team says it is not in focus, at most once a minute', async () => {
    statuses.beta = up({ focus: { on: null, paused: { until: 1, for: 'alpha' }, ended: null } });
    statuses.alpha = up({ focus: { on: { since: 1, perDay: 6, done: 0 }, paused: null, ended: null } });
    expect(await focus.reconcileFocus({ now: 1_000_000 })).toEqual([]);
    statuses.alpha = up({ focus: { on: null, paused: null, ended: { at: 2, reason: 'it ran its 4 cycles' } } });
    expect(await focus.reconcileFocus({ now: 1_000_000 + 1000 })).toEqual([]); // within the minute: not looked at
    expect(await focus.reconcileFocus({ now: 1_000_000 + 61_000 })).toEqual(['Beta']);
    expect(calls).toEqual([['beta', 'agent-kit-focus', 'unpause']]);
  });

  it('not while the focused team does not answer', async () => {
    statuses.beta = up({ focus: { on: null, paused: { until: 1, for: 'alpha' }, ended: null } });
    statuses.alpha = { reachable: false, state: 'unreachable' };
    expect(await focus.reconcileFocus({ now: 5_000_000 })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('every team in focus, for the bar under the header', () => {
    statuses.gamma = up({ focus: { on: { since: 1, until: 1795400000, perDay: 6, done: 2 }, paused: null, ended: null } });
    statuses.alpha = up(on());
    expect(focus.focusAll()).toMatchObject([{ id: 'alpha', name: 'Alpha' }, { id: 'gamma', name: 'Gamma', until: 1795400000, done: 2 }]);
    statuses.alpha = up();
    statuses.gamma = up();
    expect(focus.focusAll()).toEqual([]);
  });
});

describe('more than one team in focus (#115)', () => {
  const soon = () => Math.round(Date.now() / 1000) + 7200;

  it('a second focus starts while one runs; its pauses leave the team in focus alone', async () => {
    statuses.beta = up(on());
    const until = soon();
    const out = await focus.startFocus(user, getProject('alpha'), { mode: 'until', until, perDay: 6, pauseOthers: true });
    expect(calls).toEqual([
      ['alpha', 'agent-kit-focus', 'set', '--until', String(until), '--per-day', '6'],
      ['gamma', 'agent-kit-focus', 'pause', '--until', String(until), '--for', 'alpha']
    ]);
    expect(out.paused).toEqual(['Gamma']);
    expect(out.detail).toMatch(/In focus with Beta: they share the usage window/);
    expect(wants()).toEqual({ alpha: { until } });
  });

  it('a team already paused for a focus that ends later stays paused for it; one that ends sooner passes it on', async () => {
    const until = soon();
    statuses.beta = up(on());
    statuses.gamma = up(pausedFor('beta', until + 3600));
    await focus.startFocus(user, getProject('alpha'), { mode: 'until', until, perDay: 6, pauseOthers: true });
    expect(calls).toHaveLength(1); // gamma: still paused for beta
    calls.length = 0;
    statuses.alpha = up();
    statuses.gamma = up(pausedFor('beta', until - 3600));
    await focus.startFocus(user, getProject('alpha'), { mode: 'until', until, perDay: 6, pauseOthers: true });
    expect(calls[1]).toEqual(['gamma', 'agent-kit-focus', 'pause', '--until', String(until), '--for', 'alpha']);
  });

  it('a team paused for another focus starts only when its pause is to end', async () => {
    statuses.beta = up(on());
    statuses.alpha = up(pausedFor('beta', soon()));
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6 })).rejects.toThrow(/Alpha is paused for Beta's focus/);
    expect(calls).toHaveLength(0);
    await focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6, endPause: true });
    expect(calls).toEqual([
      ['alpha', 'agent-kit-focus', 'unpause'],
      ['alpha', 'agent-kit-focus', 'set', '--open', '--per-day', '6']
    ]);
  });

  it('a pause that cannot be ended starts no focus', async () => {
    statuses.alpha = up(pausedFor('beta', soon()));
    refuse.add('alpha unpause');
    await expect(focus.startFocus(user, getProject('alpha'), { mode: 'open', perDay: 6, endPause: true })).rejects.toThrow('no unpause here');
    expect(calls).toHaveLength(1);
  });

  it('stopping one focus passes its pauses to another focus that wants them', async () => {
    const until = soon();
    fs.writeFileSync(pausesFile, JSON.stringify({ alpha: { until: null }, beta: { until } }));
    statuses.alpha = up(on());
    statuses.beta = up(on({ until }));
    statuses.gamma = up(pausedFor('alpha'));
    const out = await focus.stopFocus(user, getProject('alpha'));
    expect(calls).toEqual([
      ['alpha', 'agent-kit-focus', 'clear', 'owner'],
      ['gamma', 'agent-kit-focus', 'pause', '--until', String(until), '--for', 'beta']
    ]);
    expect(out.detail).toMatch(/Gamma stays paused for Beta's focus/);
    expect(wants()).toEqual({ beta: { until } });
  });

  it('a focus that kept the others running takes no pauses over', async () => {
    fs.writeFileSync(pausesFile, JSON.stringify({ alpha: { until: null } }));
    statuses.alpha = up(on());
    statuses.beta = up(on()); // started without pausing the others
    statuses.gamma = up(pausedFor('alpha'));
    await focus.stopFocus(user, getProject('alpha'));
    expect(calls.at(-1)).toEqual(['gamma', 'agent-kit-focus', 'unpause']);
  });

  it('a pause whose focus ended on its VM passes on too, and the wishes of ended focuses are dropped', async () => {
    fs.writeFileSync(pausesFile, JSON.stringify({ alpha: { until: null }, beta: { until: null } }));
    statuses.alpha = up({ focus: { on: null, paused: null, ended: { at: 2, reason: 'it ran its 4 cycles' } } });
    statuses.beta = up(on());
    statuses.gamma = up(pausedFor('alpha'));
    expect(await focus.reconcileFocus({ now: 9_000_000 })).toEqual([]);
    expect(calls).toEqual([['gamma', 'agent-kit-focus', 'pause', '--open', '--for', 'beta']]);
    expect(wants()).toEqual({ beta: { until: null } });
  });

  it('what a running focus still likely takes', () => {
    const typical = { secs: 2700, costUsd: 4, n: 10 };
    const now = 1_795_000_000;
    expect(focus.focusLeft({ since: 1, until: now + 86_400, perDay: 12 }, typical, now)).toMatchObject({ cycles: 12, costUsd: 48, perDay: false });
    expect(focus.focusLeft({ since: 1, cycles: 5, done: 2, perDay: 12 }, typical, now)).toMatchObject({ cycles: 3, costUsd: 12 });
    expect(focus.focusLeft({ since: 1, perDay: 6 }, typical, now)).toMatchObject({ cycles: 6, perDay: true });
    expect(focus.focusLeft(null, typical)).toBeNull();
  });
});
