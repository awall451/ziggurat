import { error, json } from '@sveltejs/kit';
import { getProject } from '$lib/server/config.js';
import { ownerActs } from '$lib/server/escalations.js';

/**
 * The owner deals with an escalation: {action: 'answer', key, text} sends the
 * answer to the lead as a note and closes the entry; 'dismiss' closes it with
 * nothing sent; 'reopen' takes the owner's mark back.
 */
export async function POST({ params, request, locals }) {
  const project = getProject(params.id);
  if (!project) error(404, 'No such project');
  const body = await request.json().catch(() => null);
  try {
    return json(await ownerActs(project, locals.user, { action: body?.action, key: body?.key, text: body?.text }));
  } catch (e) {
    error(400, e.message);
  }
}
