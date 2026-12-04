import { error, json } from '@sveltejs/kit';
import { getProject } from '$lib/server/config.js';
import { startPlan, cancelAt, moveAt, decide, runNow, runAt, chatSay, chatEnd, chatSeen, syncBacklog, setModel } from '$lib/server/backlog.js';
import { oneshot } from '$lib/server/controls.js';
import { openPlanDraft, deletePlanDraft, DRAFT_RE } from '$lib/server/plandrafts.js';

/** Every owner action on the Backlog tab: one JSON body {action, ...}. */
export async function POST({ params, request, locals }) {
  const project = getProject(params.id);
  if (!project) error(404, 'No such project');
  const b = await request.json().catch(() => null);
  if (!b || typeof b !== 'object') error(400, 'Bad request');
  const s = (v) => String(v ?? '');
  try {
    switch (b.action) {
      case 'plan': {
        const out = await startPlan(locals.user, project, { focus: s(b.focus), at: b.at == null ? null : Number(b.at), skip: b.skip || null, maxProposals: b.maxProposals == null || b.maxProposals === '' ? null : Number(b.maxProposals), attachments: Array.isArray(b.attachments) ? b.attachments.slice(0, 8) : [] });
        // The request came from a prepared one: it is on its way now, so that one is done with.
        if (DRAFT_RE.test(s(b.draft))) {
          try {
            deletePlanDraft(project, locals.user, s(b.draft), 'started');
          } catch {
            /* already gone */
          }
        }
        return json(out);
      }
      case 'draft-open':
        return json(openPlanDraft(project, s(b.id)));
      case 'draft-delete':
        return json(deletePlanDraft(project, locals.user, s(b.id)));
      case 'move-at':
        return json(await moveAt(locals.user, project, s(b.id), Number(b.at), b.skip || null));
      case 'cancel-at':
        return json(await cancelAt(locals.user, project, s(b.id)));
      case 'decide':
        return json(await decide(locals.user, project, s(b.pid), s(b.status)));
      case 'model':
        return json(setModel(locals.user, project, s(b.pid), s(b.model)));
      case 'run':
        return json(await runNow(locals.user, project, s(b.pid), oneshot, { noBrake: b.noBrake === true }));
      case 'run-at':
        return json(await runAt(locals.user, project, s(b.pid), Number(b.at), b.skip || null, { noBrake: b.noBrake === true }));
      case 'chat': {
        const out = await chatSay(locals.user, project, s(b.plan), s(b.text));
        return json(out);
      }
      case 'chat-seen':
        return json(chatSeen(project, s(b.plan)));
      case 'chat-end':
        return json(await chatEnd(locals.user, project, s(b.plan)));
      case 'sync':
        await syncBacklog(project, { force: true });
        return json({ ok: true });
      default:
        error(400, 'Unknown action');
    }
  } catch (e) {
    if (e?.status) throw e;
    error(400, e.message);
  }
}
