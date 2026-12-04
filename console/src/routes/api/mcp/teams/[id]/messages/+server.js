import { body, reply } from '$lib/server/api.js';
import { team, sendMessage } from '$lib/server/mcpapi.js';

// An owner message to the lead, or the answer to one of its questions ({inReplyTo}). Starts no run.
export async function POST({ params, request, locals }) {
  const b = await body(request);
  return reply(() => sendMessage(team(params.id), locals.user, b), 201);
}
