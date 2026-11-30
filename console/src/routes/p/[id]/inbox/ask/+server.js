import { error, json } from '@sveltejs/kit';
import { getProject } from '$lib/server/config.js';
import { markAskRead, unmarkAsk } from '$lib/server/feedback.js';
import { audit } from '$lib/server/audit.js';

/**
 * The owner sets one of the lead's questions aside ({action: 'read', id}) or
 * takes that back ({action: 'reopen', id}). Nothing is sent to the lead: it
 * keeps to its stated default either way.
 */
export async function POST({ params, request, locals }) {
  const project = getProject(params.id);
  if (!project) error(404, 'No such project');
  const b = await request.json().catch(() => null);
  const action = String(b?.action || '');
  const id = String(b?.id || '');
  try {
    if (action === 'read') {
      const mark = markAskRead(project, id, locals.user);
      audit(locals.user, project.id, 'ask-read', { id });
      return json({ ok: true, read: mark });
    }
    if (action === 'reopen') {
      unmarkAsk(project, id);
      audit(locals.user, project.id, 'ask-reopen', { id });
      return json({ ok: true });
    }
    throw new Error('Unknown action');
  } catch (e) {
    error(400, e.message);
  }
}
