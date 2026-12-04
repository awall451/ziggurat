import { body, reply } from '$lib/server/api.js';
import { team, escalation } from '$lib/server/mcpapi.js';

// {action: 'answer', text} | {action: 'dismiss'} | {action: 'reopen'}: as on the Inbox page. Starts no run.
export async function POST({ params, request, locals }) {
  const b = await body(request);
  return reply(() => escalation(team(params.id), locals.user, params.key, b));
}
