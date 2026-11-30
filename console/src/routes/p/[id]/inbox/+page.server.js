import { error } from '@sveltejs/kit';
import { getProject } from '$lib/server/config.js';
import { threads, syncOutbox } from '$lib/server/feedback.js';
import { peekStatus } from '$lib/server/live.js';
import { escalationList } from '$lib/server/escalations.js';
import { list as backlog } from '$lib/server/backlog.js';
import { heldChanges, kitHasGateHold } from '$lib/server/gatehold.js';
import { requests as packageRequests, extraDomains, kitHasPackages } from '$lib/server/packages.js';
import { publishView } from '$lib/server/publish.js';

export async function load({ params, parent }) {
  const project = getProject(params.id);
  if (!project) error(404, 'No such project');
  await parent();
  const status = peekStatus(project.id);
  const live = status?.reachable && status.kitVersion;
  const cap = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);
  // The three reads from the VM run side by side, each with its own limit.
  const [, gateHeld, packages] = await Promise.all([
    // Wait briefly for fresh replies, but never hold the page for a slow VM.
    live ? cap(syncOutbox(project), 2500, null) : null,
    // Changes to what "done" means, held by the gate for the owner (kit 0.14).
    live && kitHasGateHold(status.kitVersion) ? cap(heldChanges(project), 12000, { held: [], settled: [], error: 'the VM took too long to answer' }) : null,
    // System packages and domains the lead asked for (kit 0.16).
    live && kitHasPackages(status.kitVersion) ? cap(packageRequests(project), 12000, { requests: [], error: 'the VM took too long to answer', gateway: null }) : null
  ]);
  // The chat with the lead about the latest plan lives on the Backlog tab (after the outbox sync).
  const plan = backlog(project, status).plans.find((x) => x.newest && !x.ended && x.chat.length);
  const backlogChat = plan ? { answered: plan.chat.filter((c) => c.reply).length, waiting: plan.waiting } : null;
  // Domains the owner added on the gateway for earlier requests: they can be taken back.
  // The last look at the gateway, never a wait (see inspectCached).
  if (packages?.requests.length && !packages.extra) packages.extra = await extraDomains(project).catch(() => null);
  // Publishing the console could not get to work by itself (a key without write access, a new host).
  const pub = publishView(project);
  const publishing = pub.auto?.waiting ? { remote: pub.remote, error: pub.auto.error, need: pub.auto.need, lastAt: pub.auto.lastAt } : null;
  return { ...threads(project), escalations: escalationList(project), backlogChat, gateHeld, packages, publishing };
}
