# Architecture

## Inside one sandbox VM

| Path | Owner | Purpose |
|---|---|---|
| `/opt/agent-kit/CHARTER.md`, `GATE-CONTRACT.md`, `lead-cycle.md` | root (read-only) | the goal and boundaries, the gate rules, the lead's per-cycle prompt |
| `/opt/agent-kit/gate/` | root | `gate-run` (orchestrator) and the project's `gate-checks` |
| `/srv/<project>.git` | `gatekeeper` | canonical repo; `main` moves only through the gate |
| `/home/agent/<project>` | `agent` | workspace; `.claude/agents/` = the team; `docs/agents/` = notes |
| `/var/lib/agent-kit/control` | root | `run` / `stop` kill switch |
| `/var/lib/agent-kit/ledger/cycles.jsonl` | `agent` | one line per lead cycle (cost estimate, turns, summary) |
| `/var/lib/agent-kit/gate/` | root | verdicts, logs, screenshots |

Three users keep the agents away from the definition of done:

- `agent` runs Claude Code (no sudo).
- `gatekeeper` owns the canonical repo and does all gate git operations. It never runs agent-written code.
- `gaterun` runs candidate code during checks and owns nothing that matters.

## A cycle

1. `agent-kit-lead.timer` starts `lead-cycle` 15 minutes after the previous cycle ended (and only if `control` says `run` and the daily cap allows). A project with a schedule starts its cycles at set times instead: see "Cycle slots" below.
2. The lead (a fresh headless session) reads the charter, the gate contract, `STATE.md`, the journal tail and `gate-status`.
3. It picks 1–3 goals and spawns one **area lead** per goal, choosing Opus for real engineering and Sonnet for small goals.
4. Each area lead works in its own git worktree: plans steps, spawns **builders** (Sonnet) per step and **scouts** (Haiku) for searches and test runs, reviews each builder's diff and commits it, runs the final checks, reports.
5. The lead reviews lightly (report, commit list, diff stat, a spot-check). Risky branches (core rules, save formats, tests, very large diffs) also get an independent **reviewer** in a fresh context.
6. Good branches become `ready/<topic>`. The lead updates `STATE.md` and the journal, submits them the same way, and ends.
7. `agent-kit-gate.timer` (every 2 minutes) fetches `ready/*`, tests each candidate on a fresh checkout as `gaterun`, and fast-forwards `main` only if all checks pass and the test count did not drop. Stacked branches merge together.

Headless rule: a cycle ends when the lead's final message is sent and **everything still running is killed**, so every subagent runs in the foreground.

## Limits and budgets

- `CLAUDE_CODE_RETRY_WATCHDOG=1` lets a cycle wait out a usage-limit reset. Attempts that hit a limit are logged `limited` and do not count toward `MAX_CYCLES_PER_DAY`, so the team resumes on its own after a reset.
- `--max-budget-usd` per cycle is a runaway brake on Claude Code's API-equivalent estimate (not a bill).
- `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` backs up the foreground rule.

## Network

One isolated bridge with no uplink and no host address. The VMs on it have no default route. A small gateway container sits on both networks and runs squid with a domain allow-list; it does not forward packets and its SSH listens on the LAN side only. See [sandbox/proxmox/README.md](../sandbox/proxmox/README.md).

The console can run in a container of its own on the LAN side (`create-console-ct.yml`). It is not on the
isolated bridge: it reaches the VMs by ssh through the gateway, like a workstation does, and its firewall
accepts connections only from the addresses the owner lists. No VM can reach it; `agent-wall-check` proves
that from inside a VM.

## Getting data out

The owner's side pulls; the VM never pushes and holds no credentials for anything else (publishing to a
remote repository is also done by the console: see below). The
[console](../console/README.md) copies transcripts, the ledger, gate history, notes and screenshots every 15
minutes (and the cycle in progress every 15 seconds while someone is watching it), append-only and without
following symlinks. Agent-owned folders are read as the `agent` user, so a path an agent swapped for a link
cannot make a root process read something else.

Screenshots (kit 0.13): on every merge the gate copies the build's `shots/*.png` to
`/var/lib/agent-kit/gate/shots/<sha>/` and adds `<time> <sha> <topic>` to `gate/shots/index`; only plain
files under 10 MB with safe names, never through a link, newest 200 builds kept. The console pulls that folder
and the Gallery groups the builds by cycle: a merge belongs to the newest cycle that started before it, and
merges before the first cycle (the gate proof) are "setup". Every build folder holds the full set, so the
console compares each file's sha256 with the newest build before the cycle and shows only the new and changed
ones; teams and the kit do nothing for this. An issue's `--shot` names one of these files as
`shots/<sha>/<file>.png`.

### The owner's own Claude session (MCP)

The same pulled data can be read from the owner's Claude Code session, to talk a team's state over before
deciding anything. `workstation/ziggurat-mcp` (an MCP server, run by Claude Code on the workstation) calls
the console's `/api/mcp/...` path with a token; the console answers from what it already holds: the teams
and what waits on the owner, a team's notes, its cycles and cost, its planning requests and proposals. It
never talks to a VM itself. Besides reading, the path can put an owner message in a team's inbox (also as
the answer to a question of the lead, or to an escalation, which then stops waiting on the owner), the same
way the Inbox page does; Claude Code asks the owner before each such call. It can also keep a planning
request as a draft (`console-data/backlog/<project>/drafts/<id>/`: `draft.json` and `att/`), which the owner
opens on the Planning tab and starts there: the draft itself never reaches the VM. It starts no run of any
kind.
What a team wrote is handed over marked as written by the team, to be read as data. Setup and the routes:
[console/README.md](../console/README.md), "Reading from a Claude session".

## Publishing to a remote repository

A project can have a remote git repository (GitHub, Gitea, GitLab: anything that takes a per-repository deploy
key over ssh). The remote is a one-way mirror of the gate's `main`, with the same commits. The VM still holds
no credentials and still cannot reach the forge: the console publishes, from outside.

| Path | Owner | Purpose |
|---|---|---|
| `/var/lib/agent-kit/publish/enabled` | root | The remote's address, once the owner has verified it. While it exists the lead is told about publishing each cycle |
| `/var/lib/agent-kit/publish/last`, `blocked` | root | What was published last; why the last attempt was refused |
| `/var/lib/agent-kit/publish-out/request.md` | `agent` | The lead's request: `Publish: yes` or `no`, a date and a short summary |
| `DATA_DIR/publish/<project>/key`, `key.pub` | console | The project's deploy key. It is made on the console and never leaves it; only the public half is shown |
| `DATA_DIR/publish/<project>/mirror.git` | console | A bare copy of `main`, what the checks run on and what is pushed from |

1. The lead ends a cycle with `owner-publish request` (a summary on stdin). All agents share one Unix user, so
   a key "only the lead can use" cannot exist inside the VM; the request is all the lead needs.
2. The console pulls the note with the cycle's other files. From then on it asks `agent-kit-publish status` once
   a minute and waits until no cycle runs, the gate is idle and every submitted branch has its verdict.
3. `agent-kit-publish bundle` writes a git bundle of `refs/heads/main` to stdout, as `gatekeeper`: only `main`,
   never a candidate branch. A bundle carries commits and nothing else: no hooks, no config.
4. The console fetches the bundle into its mirror with object checks on, then checks what the remote does not
   have yet:
   - the remote's `main` must be an ancestor of the new one. There is no forced push anywhere in the console;
   - no secrets: `gitleaks` over the new commits, and an exact match against the stored Claude token;
   - no CI files (`.github/workflows/`, `.gitea/workflows/`, `.forgejo/workflows/`, `.gitlab-ci.yml`,
     `azure-pipelines.yml`, `.circleci/`): an agent must not be able to make a forge run code.
   Without the scanner nothing is published.
5. It pushes that one commit to `refs/heads/main` with the project's key only, to a host whose key the owner
   confirmed once by its fingerprint, ignoring any ssh config.
6. It records the result (`agent-kit-publish record` or `blocked`), so the lead reads next cycle what is
   public, or why the publish was refused. A refused publish pushes nothing.

"Publish now" on the Controls tab does the same on the owner's word, without the lead's request. It still
waits for a gate pass in progress and it skips no check.

Nothing comes back: the console never fetches from the remote into a VM, so a pull request or a comment on the
forge cannot reach the agents. Protect `main` on the remote so that only the deploy key can push, and turn off
what the project does not use there (issues, wiki, CI).

## Talking to the lead

| Path | Owner | Purpose |
|---|---|---|
| `/var/lib/agent-kit/inbox/<id>/message.md`, `att/` | root | Messages from the owner. Agents cannot write here, which is what makes a message genuine |
| `/var/lib/agent-kit/inbox/.inject/<id>` | root | Marks a `priority` or `urgent` message for delivery mid-cycle |
| `/var/lib/agent-kit/outbox/<id>.md`, `<id>.d/` | `agent` | The lead's reply (`Status: done`, `planned` or `declined`) and its attachments |
| `/var/lib/agent-kit/outbox/<stamp>-a-<slug>.md` | `agent` | A question from the lead, with the default it takes if unanswered |

- `agent-kit-inbox put` (root, called by the console) checks a message before it becomes visible: id, tier,
  file names and sizes, plain files only.
- Every cycle, `lead-cycle` appends the output of `owner-inbox prompt` to the lead's prompt: the protocol and
  all open messages. Team bundles need no change, and the wording works for every theme.
- Mid-cycle, a `PostToolUse` hook (`owner-inbox-hook`, registered only for the lead's session through
  `lead-settings.json`) hands a new `priority` or `urgent` message to the lead once. For `urgent`, agents that
  are working get a fixed notice, never the message text, asking them to reach a safe point and report back;
  every agent is told at start that this notice is genuine.
- A message stays open, and is shown again each cycle, until the lead replies `done` or `declined` or the
  owner closes it. Owner messages rank above the lead's roadmap and below the charter and gate contract.
- The lead never waits for the owner: a question must state its default, and work goes on with it.

## Owner issues

Tickets for the lead, separate from the inbox. The owner raises one from a Gallery screenshot (tile menu ☰ →
"Leave a note"), drawing boxes, ellipses or freehand marks on it, or with **New issue** on the Issues tab: a
title, kind and description, with no picture, one picture of the owner's own (marked up the same way), and
from kit 0.7 up to 8 more files (logs, more pictures; a marked-up extra picture goes along as
`<name>-markup.png`). The console's Issues tab shows them as a board: New, In progress, Done (won't fix sits
in Done), with a filter by kind and a search.

| Path | Owner | Purpose |
|---|---|---|
| `/var/lib/agent-kit/issues/<id>/issue.md`, `shot.png`, `markup.png` | root | The issue, the screenshot (or the owner's picture), and the same with the owner's markup flattened on it |
| `/var/lib/agent-kit/issues/<id>/att/<file>` | root | Files the owner attached on the Issues page (kit 0.7): plain files, at most 8, 20 MB each |
| `/var/lib/agent-kit/issues/.owner/<id>` | root | `<status> <date>` when the owner moved the issue on the board |
| `/var/lib/agent-kit/issues-out/<id>.md` | `agent` | The lead's latest update: `Status: in_progress`, `done` or `wontfix`, optional `Fixed-shot:` |
| `/var/lib/agent-kit/issues-out/<id>/<time>-<rand>.md` | `agent` | Every update the lead made, with its comment (kit 0.32): none is lost between two pulls |

- `agent-kit-issues put` (root, called by the console) accepts only `issue.md`, `shot.png`, `markup.png` and
  plain files directly in `att/` with plain names (the same rules as inbox attachments). `owner-issues show`
  and the prompt list the attachment paths for the lead.
  `agent-kit-issues set` records an owner move.
- Every cycle, `lead-cycle` appends `owner-issues prompt` after the inbox: the protocol and all open issues.
  Issues are never injected mid-cycle; they weigh like a `note`.
- The lead always triages: assigns the issue to the team (`in_progress`), reports `done` with an optional newer
  gallery shot (the console shows before and after), or `wontfix` with a reason.
- The newer of the owner's move and the lead's update wins, on the VM and in the console.
- In the console an issue is tied to its gallery *screen* (the file name without its number prefix), not to
  one day's file, so a tile keeps its dot after screenshots are regenerated: amber while any issue for that
  screen is open, green once all are resolved. Console copies live in `DATA_DIR/issues/<project>/`.

## Controls

All root-owned, all run from outside by the owner (or the console):

| Command | Does |
|---|---|
| `agent-kit-halt [reason]` | Kill switch, lead timer off, the cycle in progress stopped, and the team's own units that run Claude stopped. Other team services keep running. Records what it turned off |
| `agent-kit-resume [--no-timer]` | Clears the stop, restores exactly what the halt turned off, enables the lead timer |
| `agent-kit-halt-after set [--wrap-up] [reason]` / `clear` | Halt when the cycle in progress has ended, and the gate has judged what it submitted, instead of cutting it short (see below) |
| `agent-kit-oneshot start <id> <from>` | On a halted or idle team: one cycle for one job from the owner, then back to what it was (see below) |
| `agent-kit-halt-at set <unix-seconds>` | A halt at a fixed time (checked every minute, survives a reboot). The daily cap counts cycles, not hours |
| `agent-kit-caps set <KEY> <VALUE>` | Cycle cap, budget and models, kept in `/etc/agent-kit/caps.env` |
| `agent-kit-schedule set` / `clear` / `show` | Start cycles at set times (see below) |
| `agent-kit-gate pause` / `resume` | Pause the merge gate on its own |
| `agent-kit-units` | The team's own systemd user units and whether a halt stops them |

### Cycle slots

A team that is not halted is idle by default (kit 0.35): a cycle starts only at a slot of its schedule, in
focus, or when the owner asks for one (Run a cycle now, a one-shot job, a planning cycle). Before kit 0.35 a
team without a schedule ran its cycles back to back until the daily cap was used up. The daily cap stays a
brake on slots and focus.

```
tz Europe/Amsterdam
slot daily 01:00
slot mon,wed,fri 13:30
```

That is `/etc/agent-kit/schedule` (root-owned), written by `agent-kit-schedule set` after it has checked
every line. Times are local to `tz`; daylight saving is the VM's `date` doing its job.

1. Every minute `agent-kit-tick` runs `agent-kit-schedule tick` (after the check for a due halt). A slot is due
   in its own minute, or up to 10 minutes late if the VM was busy or had just booted.
2. For a due slot the script decides once and writes one line to `/var/lib/agent-kit/schedule.log`:
   `started`, or `skipped:` with the reason (halted, lead timer off, a cycle is still running, a one-shot job, a
   pending halt, the daily cap). A skipped slot is not queued and a missed one is not caught up.
3. To start, it leaves a root-owned marker, `/var/lib/agent-kit/slot` (`<slot> <unix time>`), and starts the
   lead's unit. `lead-cycle` runs a normal cycle only with a marker younger than five minutes, and uses each
   marker once; the ledger line of that cycle carries `slot`.
4. The 15-minute lead timer keeps firing and finds nothing to do ("waiting for the next slot"). It stays the
   switch that says the team is on, so halt, resume, halt after the cycle and one-shot jobs work exactly as
   without a schedule. A one-shot job ignores the schedule, as it ignores the cap.

The schedule lives on the VM and the VM starts the cycles: a team keeps its times when the console is off.
The console's Schedule page reads the file with the status, shows all projects on one timeline and replaces a
project's schedule through `agent-kit-schedule set`. `clear` returns a team to back-to-back cycles.

### Halt after the cycle

`agent-kit-halt` stops a cycle where it stands. `agent-kit-halt-after set` lets it finish first.

1. `set` writes a note, `/var/lib/agent-kit/halt-after`. Nothing else changes: the cycle runs on.
2. While the note is there `lead-cycle` starts no new cycle.
3. Every minute `agent-kit-tick` runs `agent-kit-halt --if-due`, which asks `agent-kit-halt-after due`. It is due
   once the lead's unit is no longer running **and** the gate has started a pass since the cycle ended
   (`gate-run` writes `gate/pass-started`). That pass judges everything the cycle submitted and finishes on its
   own after the stop, so the last cycle's work still reaches main. A paused gate is not waited for, and a gate
   that starts no pass within 45 minutes (`HALT_AFTER_GATE_WAIT`, seconds, in `project.env`) is not either.
4. Then it is an ordinary halt: timer off, the team's own units that run Claude stopped, control `stop after
   cycle: <reason>`.

With no cycle running there is only the gate to wait for, so the halt comes within a few minutes.

`--wrap-up` also tells the lead and each agent, once, to wind down: finish the step in hand, start nothing new,
submit and record. It travels the same way as an owner message (`owner-inbox-hook`, after the next tool call),
so an agent that makes no tool calls, such as a lead that is only waiting for a usage limit to lift, does not
get it. Without `--wrap-up` nobody is told and the cycle takes its usual length.

`clear`, a resume or any halt drops the note. A scheduled stop still applies, whichever comes first. During a
one-shot job it is refused: that team halts at the end of its cycle anyway.

### Upgrading the kit while a cycle runs

`install.sh --upgrade` does not have to wait for a halt. It puts every file in place as a new file (`install`,
`ln -sf`), so a script that is running keeps the version it started with, and `systemctl daemon-reload` does
not restart a running unit. The cycle in progress finishes with the `lead-cycle` it began with; the helper
scripts it calls, the hook, the gate's next pass and every later cycle use the new kit at once. The kit's tests
cover the file replacement; the rest is how systemd behaves and has not been tried on a live team by these
tests. New controls that work through the tick or the hook (halt after the cycle, the wrap-up notice) apply to
a cycle that was already running when the kit was upgraded.

### One-shot job

For feedback and fixes the owner wants now. On a halted team, without letting it run on; on an idle team
(set to run, but no cycle running: between cycles, or the daily cycle cap used up), without waiting for the
next cycle. Not while a cycle runs: that cycle takes inbox messages.

1. `agent-kit-oneshot start` stores the job as an owner message (tier `oneshot`, same checks as any message),
   writes the marker `/var/lib/agent-kit/oneshot`, sets `control` to `run oneshot <id>` so that the gate runs,
   and starts `agent-kit-lead.service` once. The marker is `<id> <since> <after>`: `after` is `halt` on a
   halted team and `run` on an idle one. On a halted team the lead timer stays off and the team's own units stay
   stopped. On an idle team the lead timer is stopped first, so no timer cycle can start in the job's place
   (a start the timer has already queued counts as a running cycle and refuses the job).
   If the cycle cannot be started, all of it is undone, the stored message included, and the timer is back on.
2. `lead-cycle` sees the marker (it must agree with the control line) and builds a different prompt:
   `owner-inbox oneshot <id> --head` (a notice that this is a one-shot cycle), then the team's own
   `lead-cycle.md`, then `owner-inbox prompt`, then `owner-inbox oneshot <id>`: the job in full and the rules.
   The notice comes first because the team's instructions say the opposite in their first steps (pick roadmap
   work, resume or remove leftover worktrees). The rules: do this job and nothing else, leave interrupted work
   alone, plan, delegate as usual, ask with a default if unsure, wait for the gate with `gate-wait`, reply to
   the message, end. The team's own `lead-cycle.md` is not changed, and a normal cycle's prompt is the same
   as before. (From kit 0.23 the cycle's number comes right after the notice; see "The cycle's number".)
3. When the cycle ends for any reason, the unit's `ExecStopPost` runs `agent-kit-oneshot finish`. On a halted
   team it writes `stop` again and no second cycle starts. On an idle team it writes `run after one-shot job
   <id> ...` and starts the lead timer again (if it is enabled): the next normal cycle comes 15 minutes later,
   if the daily cap allows. If the VM loses power mid-job, `finish` never runs: `agent-kit-tick` calls
   `agent-kit-oneshot reap` every minute, which does the same once a job has no cycle. A marker without the
   third field (from kit 0.5) means `halt`.

`finish` runs as root at the end of every cycle. The lead's unit reads `agent.env`, whose `PATH` starts with a
folder the agent can write to, so the unit starts `finish` with an empty environment and the script sets its
own `PATH`. `gate-run` reads `agent.env` too and resets its `PATH` after that, for the same reason.

- The cycle budget applies. The daily cycle cap does not block a one-shot job (the owner asked for it), but the
  cycle is counted. The ledger line of the cycle carries `oneshot: <id>`.
- During the job every owner message, notes included, is delivered mid-cycle, since no later cycle would read it.
- Open owner issues wait for a normal cycle, like other open messages, unless the job names them. Naming
  issues in a job is how to get them fixed now without resuming the team; the lead reports on those with
  `owner-issues update` as usual.
- The gate runs for the length of the job. Branches that were submitted before the halt and not yet judged are
  tested and merged then, as they would be on a resume. Unfinished work (worktrees, `work/*` branches) is not
  touched.
- `gate-wait <topic>...` is for the lead: it waits for the verdict on the commits it submitted. One call waits
  90 seconds at most, so that it fits in a tool call, and says when to call it again.
- A halt stops the job like any cycle; a resume during the job turns it into a normal run. A halt after the
  cycle (`agent-kit-halt-after`) can be asked for during a job on an idle team, and applies when it ends.
- The lead is told which of the two it is (`owner-inbox oneshot` reads the marker): halted again after the
  job, or back to the normal schedule.
- If the job's cycle ends before the lead answered `done` or `declined` (a halt, a usage limit, the budget),
  the message stays open. The owner can start the job again from the Inbox (`agent-kit-oneshot start` with
  the same id), or resume the team: a normal cycle treats an open `oneshot` message as `priority`.

### Planning cycle and backlog

From kit 0.10. An extra lane next to the normal cycles, not a replacement: the owner asks the lead to
"find what to do next", the lead writes proposals with estimates and no code, and the owner decides.
Normal cycles keep choosing and doing their own work as before.

- A planning cycle is a one-shot job with a `-p-` id: `agent-kit-oneshot start <id> <from> --plan`, with an
  optional focus text on stdin. The request goes to `backlog/plans/<id>/request.md` (root-owned) through
  `agent-kit-backlog plan`, not to the inbox, so normal cycles never see it as an open owner message.
  `backlog/current` names the newest plan. Same rules as a one-shot job otherwise: on a halted or idle
  team, not while a cycle runs, counted in the ledger, not blocked by the daily cap.
- `lead-cycle` builds its prompt from `owner-backlog plan <id> --head`, the team's `lead-cycle.md`, the
  usual sections, and `owner-backlog plan <id>`: the request, the rules (read notes before code, no code,
  at most 90 minutes per proposal, split and order larger work, 3 to 8 proposals) and the last 10 ledger
  lines as numbers to estimate from. It runs with `--tools Read,Grep,Glob,Bash` (no Edit, Write, agents or
  scheduling tools) and `PLAN_BUDGET_USD` (default 2). The shell stays, for `owner-backlog`, so the kit
  also hashes the workspace (HEAD, status, worktrees, branches) before and after: a change sets
  `touched_code: true` on the ledger line, and the console shows it.
- The session id goes to `ledger/plans/<id>`, for the chat.
- `owner-backlog propose` writes `backlog-out/<pid>.md` (agent): `Plan`, `Rev`, `Date`, `Title`, `Minutes`
  (1-90), `Cost-usd`, `Confidence` (low, medium, high), `Areas`, `Depends`, `Order`, `Risk`, `---`, then why
  and steps (at most 8000 bytes). `owner-backlog revise <pid>` writes the next revision.
- The owner's decision is root-owned: `agent-kit-backlog set <pid> approved|rejected|new <rev>` writes
  `backlog/.owner/<pid>`. It counts only for the revision the owner saw; a later revision needs a new one.
- An approved item runs as a one-shot job the owner starts, now or at a set time (below). Nothing runs by
  itself, unless the owner sets `FREE_TAKE_APPROVED=1` (`agent-kit-caps`, off by default): then a normal
  cycle's prompt offers the approved items, and the lead marks the one it takes with `owner-backlog taken`.
- Every normal cycle's prompt has a short "Backlog" section that says the lane exists.

| Path | Owner | What |
|---|---|---|
| `/var/lib/agent-kit/backlog/plans/<id>/request.md` | root | What the owner asked the lead to plan |
| `/var/lib/agent-kit/backlog/current` | root | The newest plan id: the only one a chat can resume |
| `/var/lib/agent-kit/backlog/.owner/<pid>` | root | `<status> <rev> <utc>` |
| `/var/lib/agent-kit/backlog/chat/<id>/<msgid>.md` | root | The owner's chat messages; `.ended` when the owner ended the chat |
| `/var/lib/agent-kit/backlog-out/<pid>.md` | agent | The lead's proposals, data to check |
| `/var/lib/agent-kit/backlog-out/chat/<id>/<msgid>.md` | agent | The lead's answers (`Re`, `Status: ok|error`, `Date`, `---`, text) |
| `/var/lib/agent-kit/ledger/plans/<id>` | agent | The planning cycle's session id |

From kit 0.22 a proposal may carry `Model: sonnet` or `Model: opus` (`owner-backlog propose --model`): the
model the lead would give the job's tech lead. The Planning tab shows it on the proposal, and the owner
may choose the other before the job is started or set for a time. The choice is kept in the console
(`<data>/backlog/<project>/models/`) and stated in the job's text, which is what the lead acts on.

### Chat with the lead

After a planning cycle the owner can talk with the lead about its proposals. There is no process waiting
for the owner: each message resumes the planning cycle's own session for one answer, so the lead keeps
what it read.

1. `agent-kit-chat say <plan-id> <msgid> <from>` (text on stdin, at most 20 KB) stores the message
   root-side, writes the marker `/var/lib/agent-kit/chat` and starts `agent-kit-chat.service`. It refuses
   while that plan's own planning cycle runs, while a turn is still answering, for any plan but the newest,
   and after the owner ended the chat (`agent-kit-chat end`). From kit 0.10.1 a turn may run next to a
   normal cycle or a one-shot job (a Run now from the backlog): the chat notice names the job that is
   running (and its backlog item), so the lead keeps it in mind. The chat process does not set
   `ZIGGURAT_LEAD_SESSION`, so owner messages are never delivered into it.
2. `lead-chat` (as `agent`, in the workspace like a cycle) runs `claude -p --resume <session id>` with the
   chat notice and the message. Tool limits and the permission mode are not kept by a resumed session, so
   it passes them every turn: the same tools as a planning cycle, `CHAT_BUDGET_USD` (default 3 from kit
   0.12; it was 1). An answer stopped at that budget says so in its reply, with what it would have cost. The lead
   may revise or add proposals; still no code. The answer goes to `backlog-out/chat/`.
3. The ledger line has `kind: chat`, `counted: false` and this turn's cost only: a resumed run reports the
   whole session's total, so `lead-chat` subtracts what the ledger already holds for that session.
4. `ExecStopPost` runs `agent-kit-chat finish`, which drops the marker; `agent-kit-tick` reaps a marker whose
   turn is gone. A cycle may start while a turn answers. A halt stops a turn too. With a cycle running
   next to a turn, its `touched_code` is null: the workspace changes for the cycle's own reasons.

On a subscription the prompt cache lasts an hour. A turn later than that would read the whole session
again at the full rate (measured: 40 to 65 thousand tokens). So from kit 0.21 a turn that comes more
than an hour after the session last ran does not resume it: `lead-chat` starts a new session from
`owner-backlog chat <plan> <msg> --fresh` (the planning request, the plan's proposals with the owner's
decisions, the last twelve exchanges of the chat), and writes the new session id to `ledger/plans/<plan>`,
so later turns resume that one. The lead reads code again only when a question needs it.

`CHAT_EFFORT` (agent-kit-caps, Controls) is the thinking effort of a chat answer; `medium`, the default, is
what Claude Code uses anyway. Thinking was about 2% of what chat costs, so a lower level saves little.

### The Chat tab: conversations with the lead (kit 0.33)

Next to the plan chat, each project has a **Chat** tab: named conversations with the lead that are not
about a plan. The console names a conversation (`<utc>-t-<hex6>`) and keeps its title; the kit only
knows its id.

| Path | Owner | What |
|---|---|---|
| `/var/lib/agent-kit/talk/<talk-id>/<msgid>.md` | root | The owner's message, with `Model:` and `Effort:` when asked for |
| `/var/lib/agent-kit/talk/<talk-id>/att/<msgid>/` | root | Files sent with a message (at most 8, 20 MB each) |
| `/var/lib/agent-kit/talk-out/<talk-id>/<msgid>.md` | agent | The lead's answer, as for a plan chat |
| `/var/lib/agent-kit/talk-out/<talk-id>/<msgid>.jsonl` | agent | The turn's events as they happen (`stream-json`) |
| `/var/lib/agent-kit/ledger/talks/<talk-id>` | agent | The conversation's session id |

- `agent-kit-chat say <talk-id> <msgid> <from> [--model fable|opus|sonnet|haiku] [--effort low…max]
  [--files]` stores the message (with `--files`, stdin is a tar of `body.md` and `att/`, checked like a
  planning request's) and starts the same `agent-kit-chat.service`. The marker is shared with the plan
  chat: one answer at a time per team.
- `lead-chat` starts a new session for a conversation's first message, resumes it after that, and starts
  a new one after an hour's pause (the same rule as the plan chat), from `owner-backlog talk <talk-id>
  <msgid> [--fresh]`: the talk notice (`[agent-kit owner talk]`), the open owner issues and the last
  twelve exchanges. Talk only, with the plan chat's tools and budget. The model and effort are the
  message's, else `LEAD_MODEL` and `CHAT_EFFORT`. Switching model mid-conversation re-reads the session
  at the full rate: the prompt cache belongs to one model.
- The turn runs with `--output-format stream-json --verbose` into `talk-out/<talk-id>/<msgid>.jsonl`, which
  the console reads while the turn runs to show the lead's steps; the last line, the result, gives the
  answer and the figures.
- The ledger line has `kind: talk`, `talk`, `chat` (the message), `plan: null`, `counted: false`, this
  turn's cost, the model and effort asked for, and `tokens`/`models` from the run's `modelUsage`. Like
  plan chat turns, talk turns are not cycles: the cap and every cycle figure leave them out.

### Scheduled one-shot job

From kit 0.10. `agent-kit-oneshot at <unix> <id> <from> [--plan]` keeps a job (or a planning request) in
`oneshot-at/` (root, 700), not in the inbox, until its time: from 30 seconds to 31 days ahead. `unat <id>`
cancels it, `list-at` lists them. Every minute `agent-kit-tick` runs `agent-kit-oneshot due`, after the
slots: a job whose time has come goes through the normal `start`. If the team is busy (a cycle, another job)
it tries again each minute; after 4 hours it drops the job and writes `missed` to `schedule.log` (`job:<id>`
in the slot field), so nothing starts half a day late. One start per tick.

### Jobs that build on each other, and the overrun brake (kit 0.18)

A timed job used to be a time and a sender. The console now also passes what it knows about a backlog job:
`--minutes N` (the proposal's estimate), `--after <job>,…` (the jobs of the items it `Depends` on, for those
that have a job) and `--no-brake` (the owner's "No time limit"). They are kept beside the job
(`oneshot-at/<id>.meta`) and, while it runs, in `$STATE/oneshot.meta`.

**Waiting for what it builds on.** `due` does not start a job with `--after` before each of those jobs has a
ledger line that ended well (not halted, not stopped, no error), the gate has started a pass since that end
with no submitted branch left unjudged, and no change is held for the owner. Until then it writes why it
waits to `oneshot-at/<id>.wait` (`pending`, `running`, `failed`, `held`, `merge`; `busy` when only the team
is busy), `list-at` prints it, and the console shows it ("waiting for #1 to merge", "waiting for your
approval"). A job that waits for another does not hold up the next due job. It is dropped as `missed` four
hours after its time, with the reason; time spent waiting for the owner's approval does not count. "Merged"
is judged for the team, not per branch: the VM has no link from a job to its branches, so a job may wait a
little longer than needed, never start too early. A dependency without a job cannot be waited for; the
console says so when such a job is set.

**The brake.** Every minute `agent-kit-oneshot brake` looks at the running job. With an estimate and the
brake on: at max(1.5 × estimate, estimate + 10 min) it writes `$STATE/oneshot.wrap`, which
`owner-inbox-hook` delivers to the lead and each agent once (the same way as the wrap-up of a halt after the
cycle): start nothing new, submit what is ready, say what is left. At max(2 × estimate, estimate + 20 min)
it stops the lead's unit. The cycle ends as with a halt (the ledger line has `halted` and `overrun: true`),
`finish` puts the team back to what it was before the job, and `schedule.log` gets `job:<id> … stopped`.
Work that was not submitted stays on its branches. Normal cycles, planning cycles and jobs set by an older
kit carry no estimate and are never braked; the budget and the unit's 12 hours stay their limits.

**On the timeline.** A running job past its estimate grows in the warning colour. A waiting job whose team
is busy, or which builds on a job that has not merged, shows a second outline where it is likely to start
(`expectedStarts`). Placing or moving a job close behind another of its team (less than half that job's
estimate, at least 15 minutes, plus 5 for the gate), or before the job it builds on would be merged, gives a
note with a start that leaves room (`gapNote`): a note, never a refusal. Jobs of different teams at the same
time are pointed out, since every team draws on the same usage limit.

### Planned issues and jobs on the timeline

From kit 0.11. Approving a proposal on the Planning tab also raises an owner issue of kind `planned` (made by the
console, not by the owner's own forms). It holds the job's text and a link to the proposal. Normal cycles do
not see planned issues (`owner-issues prompt` leaves them out) unless the owner allows them to take approved
items (`FREE_TAKE_APPROVED=1`). The one-shot job of that item names the issue, so the lead sets it
`in_progress` and `done` as usual. A later revision approved again replaces the issue (the old one becomes
`wontfix`); rejecting closes it. Planned issues are not counted in the Issues tab's badge.

The Schedule page draws backlog jobs from the console's own run records, the VM's status (jobs set for a
time, the job running) and the ledger: the estimate dashed, what ran hatched, hover for the title, click for
the proposal. Run now shows a running bar at once. A job set for a time can be moved (`unat`, then `at` again
with the stored job) or cancelled there. On the Planning tab, "Schedule ▾ → On the timeline…" opens a day of all
teams in a pop-up: the job's estimate follows the pointer in its team's row and a click picks the start.

### Issues as tickets

From kit 0.12. An issue has a number per team (`#12`, given by the console, `Number:` in its header) and
a priority (`low`, `normal`, `high`, `urgent`; `Priority:`). `owner-issues prompt` lists open issues
most urgent first and says what each priority means. The owner can change an issue after raising it:
`agent-kit-issues amend` replaces `issue.md` (keeping `Raised:`, adding `Amended:`), adds new files under
`att/` (never overwriting, 8 at most) and may change kind and priority; `--quiet` (giving old issues their
number) does not count as a change. `agent-kit-issues note` appends to the root-owned `notes.md`. An issue
changed or noted after the lead's last update is marked "changed by the owner since your last update". A
long issue text is cut at 3000 characters in the prompt, but its status, picture and file paths, the
latest notes and the last update always follow. `owner-issues update … done --commit <sha>` records
`Fixed-in:`, shown on the issue as "Fixed in".

### Comments on an issue

From kit 0.32 an issue has a thread of comments. The owner's (shown as **Boss**) are the notes above;
the lead's is the text it sends on stdin with `owner-issues update`, on the call it already makes, so a
comment costs no extra model turn. It is required for `done` and `wontfix` (a line or two: what was done,
or why not) and cut at 600 characters. Every update is also kept as its own file under
`issues-out/<id>/`; the console reads those (and the single `<id>.md` of older kits), records each one
as a comment even when the status did not change, and shows the thread with the status changes in time
order. Updates from before kit 0.32 come in from the issue's history.

On the console, **Fix now** on an open issue starts a one-shot job whose text names the issue (the
same rules as any one-shot job: on a halted or idle team, not while a cycle runs).

### What "done" means: owner-held check changes

From kit 0.14 a project can name the paths that define its checks in `GATE_OWNER_PATHS` (project.env, for
example `tools/check tools/check.d`). A ready branch that changes any of them passes the checks as usual but is
**held**: the gate records `held` and does not merge. The lead explains the change with
`owner-gate explain <topic>` (plain words on stdin, to the agent-owned `gate-out/<topic>.md`). The console's
Inbox shows each held change with that explanation and the diff of the owner paths. **Approve** runs
`agent-kit-gate approve <sha>` (root writes `gate/approved/<sha>`); the gate then judges that commit again and
merges it if it still passes. **Decline** runs `agent-kit-gate deny <sha>` and the verdict becomes `failed`. A new
commit on the branch needs a new approval. Projects without `GATE_OWNER_PATHS` behave as before.

`kit/vm/gate/neutral-gate-checks` is a language-neutral `gate-checks`: it runs the repository's own
`tools/check <outdir>`, which prints the `STEP` lines and `TESTS_PASSED=<n>` and may write screenshots. With
`GATE_OWNER_PATHS` covering `tools/check`, the team can set up checks for any language while the owner keeps the
last word on what they test, and the gate's own rules (no drop in passed tests, rebased on main) still apply.

### One-day changes and overlaps

From kit 0.14.1. The schedule file may hold `move <date> <days@HH:MM> <HH:MM>` and `skip <date> <days@HH:MM>`
lines: that day only, a start is moved or dropped, like one event of a recurring calendar entry (a moved
start keeps its slot's name in the log). On the Schedule page, dragging a start asks "Only <that day>" or
"Every day". `agent-kit-schedule skip|unskip <slot> <date>` drops one start without a new schedule; the
console uses it when a backlog job is given that time.

Placing or moving a backlog job checks its row first: if it overlaps a planned cycle or another job, the
owner chooses "Place it after", "Skip that cycle" (one cycle only) or another time. A job that still meets a
running cycle waits up to 4 hours (was 30 minutes); a job dropped after that shows as missed on the timeline
and on its backlog card.

### New projects from a team template (kit 0.15)

`templates/` holds team templates: how a team works, not which language it uses. Standard (lead, two tech
leads, builders, scouts, reviewer, QA), Small (one tech lead on cheaper models, no QA) and Device (Standard plus
the rules for software that runs on hardware the VM does not have: an emulator first, `docs/BENCH-TEST.md` for
what only the owner can try). Each charter has a `{{goal}}` slot for the owner's goal, inserted as written by
`tools/render-team.py --goal-file`. All three ship `kit/vm/gate/neutral-gate-checks` and set
`GATE_OWNER_PATHS=tools/check,tools/check.d`; they share the neutral seed in `templates/_seed/` (a placeholder
`tools/check` that runs `tests/*.sh`, and `tests/seed.sh` for the gate proof). The console adds the owner's
documents to the seed's `docs/` and writes its README from the name and the goal. The team's first jobs are
choosing the stack and writing the real `tools/check`, which waits for the owner's approval.

A planning request can start with the line `Max-proposals: N` (1 to 8): `agent-kit-backlog plan` keeps it as a
header, the planning rules say "at most N", and `owner-backlog propose` refuses more. The console's "When it's
ready" option starts one such planning cycle after the gate proof passes; the team halts again when it ends.

### Packages and domains after the VM exists (kit 0.16)

The lead is not root and the proxy is closed, so it asks: `owner-packages request apt:<package>`,
`recipe:<name>[@<version>]` (root-owned install scripts in `kit/vm/recipes/`, each naming the domains it needs) or
`domain:<domain>`, with the reason on stdin, to `packages-out/<rid>.md`. The console's Inbox shows each request
with the reason and which of its domains the gateway still lacks. **Approve** first adds the missing domains on
the gateway (`/usr/local/sbin/agent-allow add`, which appends to `/etc/squid/agent-allow-extra.txt` and reloads
squid; the gateway playbook never rewrites that file), then runs `agent-kit-packages approve <rid>`, which copies
the checked request into the root-owned `packages/.owner/<rid>`. The tick starts `agent-kit-packages.service`
every minute: when no cycle, chat turn or one-shot job is running it installs one approved request, in approval
order, through the proxy (`packages/results/<rid>`, `packages/logs/<rid>.log`). The lead's prompt lists its
requests and the end of a failed install's log. New VMs also get `python3-venv` and `python3-pip` from
cloud-init.

### Files the console fetches for a recipe (kit 0.17)

Some downloads come from a domain the gateway must not allow. Playwright's Chromium is Chrome for Testing:
`cdn.playwright.dev` redirects to `storage.googleapis.com`, the proxy can only allow whole domains, and any
Google Cloud bucket can be set up to take uploads, so allowing it would be a way out of the sandbox. A recipe
with such downloads has a `# Fetch:` header naming where the console may fetch from, as `host` or
`host/path/` entries (`storage.googleapis.com/chrome-for-testing-public/`), and two steps:

1. After the approval, `agent-kit-packages due` runs `<recipe> needs <version>`. The recipe prints the files
   it wants, one `<https url> <name>` per line (for Playwright: its own `install --dry-run`, inside the
   sandbox). The kit checks the shape of each line and keeps the list in `packages/needs/<rid>`; the request
   is `fetching`.
2. The console sees it (the status counts fetching requests; after an approval or a retry it also looks every
   half minute for a while). The list comes from inside the sandbox and is treated as hostile: every address,
   and every redirect on the way, must be https on the standard port, with no login and no query, on a host
   and under a path the header of the **console's own copy** of the recipe names. Without that check a team
   could make the console fetch from the home network, or carry data out in an address. No code from outside
   runs on the console: it downloads the named files (600 MB a file, 1.5 GB a request, 10 files) into
   `console-data/packages-cache/<recipe>/<version>/`, keeping the newest three versions.
3. It hands them to the VM as a tar on stdin: `agent-kit-packages files <rid>`. The kit takes plain files
   only (no links, no hard links), exactly the names that were asked for, each matching the `SHA256SUMS` the
   console sent, into the root-owned `packages/files/<rid>/`.
4. The next tick runs `<recipe> install <version>` with `AGENT_KIT_FILES` set to that folder, then removes it.
   The Playwright recipe serves the folder on localhost to Playwright's own installer
   (`PLAYWRIGHT_DOWNLOAD_HOST`), so each build lands where Playwright expects it; the system libraries still
   come from the Ubuntu archives through the proxy.

A second VM on the same version is served from the cache. When the files cannot be had (an address off the
list, a file too large), the console says why with `agent-kit-packages fetch-failed <rid>` and the request
fails with that reason. A failed request shows the end of its log on the Inbox and has **Try again**
(`agent-kit-packages retry <rid>`: it starts over on the next tick). `agent-allow remove <domain>` takes a
domain the owner added back off the gateway (never one of the playbook's base list); the Inbox lists those
domains with **Remove**.

### One VM, one project

A deleted VM's id and address can be given to the next VM. The console therefore checks, for every project,
that its VM is its own:
- **The VM names its project.** The status read includes `PROJECT=` from `/etc/agent-kit/project.env`. When it
  names another project, the console shows "Not this project's VM", shows none of that VM's data as this
  project's, and refuses every kit call and pull for it.
- **No two entries on one VM.** Two project entries with the same VM id on the same target, the same address
  (and jump host) or the same ssh alias are both marked and blocked the same way. Saving a new entry for a VM
  another project has is refused, and the New project wizard refuses a VM id the console still has a project for.

**Deleting a team's VM:** remove its project in the console first (Settings), then delete the VM on the host.

### Ledger kinds

From kit 0.10 every ledger line has `kind`: `normal`, `oneshot`, `plan` or `chat`, and `plan` (the plan id,
or null). Planning and chat lines also carry `touched_code`.

From kit 0.19 a cycle's line also has `tokens` (input, output, cache read, cache write and thinking of the
whole run, sub-agents included), `models` (the same per model, with Claude Code's own cost figure) and
`est_min` (the estimate of a job that had one, else null).

### The cycle's number (kit 0.23)

`lead-cycle` tells the lead which cycle this is: one short paragraph, first in a normal cycle's prompt and
right after the notice of a one-shot or planning cycle. The number is the cycle's place in the ledger,
counted as the console counts it: every counted cycle with a session (normal, one-shot, planning), plus
one. A try that hit a usage limit takes no number. The lead uses it in its report, its notes, its briefs
and its branch names, so the number the owner sees in the console is the number the lead writes. Before
this, each lead kept its own count, which drifted (one skipped planning cycles, another early one-shot
jobs). Earlier entries in a team's notes keep their old numbers.

### Cost rules from the kit (kit 0.20)

`agent-kit-rules` holds a few working rules that cut waste without touching quality. Every agent the
lead starts gets them at its start (the `SubagentStart` hook), and the lead gets its own in the cycle
prompt; a planning cycle gets none. They are: never wait idle for more than 4 minutes in one command;
helpers run only the tests for what they touched, the tech lead runs the lint step and the tests for
its branch (from kit 0.34; before, it ran the full check once per branch), and the gate's run is the one
full check, unless the branch changes what many parts rely on (shared code, test setup, data formats,
the build or `tools/check`); a small step is done by the tech lead itself; a goal that fails on the smaller
model is started again on the larger one with `Redo on Opus:` at the start of the agent's description,
which the Usage tab counts. A team's own instructions stay as they are.

Why the gate's run became the one full check (kit 0.34): a small one-shot job on a team whose suite
takes 10 minutes ran 25 minutes, because the tech lead's full check and the gate's ran one after the
other. Across four teams' gate histories (272 runs) only two branches failed the gate on a real test
failure; the team whose tech leads hardly ran the full check themselves had none in 92 merges.

An agent's prompt cache lives 5 minutes, the lead's one hour. A tech lead waits on its helpers for
longer than 5 minutes and then pays for its whole context again, so the templates give tech leads the
one-hour cache (`experimental: cacheTtl: 1h` in the agent's header). Claude Code reads that only from
the team's own agent files, so a team that lacks it is asked, in a normal cycle's prompt, to add the two
lines and submit them through the gate; the notice stops once they are on main.

### History of runs

The console keeps one line per finished run in `<data>/metrics/<project>.jsonl`, written after a pull once
the run's ledger line has arrived: kind, minutes, outcome, the estimate against what it took, tokens and
cost by class and role, the model of each area lead, context written to the cache again after a wait,
goals done again on the larger model, and the gate's verdicts during the run. It stays when transcripts
are cleaned up. The Usage tab shows it per week under "Over time"; `/p/<id>/usage/metrics.json` gives the
same as data. A planning cycle's prompt tells the lead how its last jobs ran against their estimates.

A team unit counts as a token spender when it is listed in `/etc/agent-kit/token-units`, or when what it
executes mentions `claude`; `/etc/agent-kit/keep-units` overrides both.
