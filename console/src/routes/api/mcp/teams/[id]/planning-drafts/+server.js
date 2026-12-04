import { body, reply } from '$lib/server/api.js';
import { team, planDraftCreate } from '$lib/server/mcpapi.js';

// Keep a planning request for the owner to start. Nothing goes to the VM and no cycle starts.
export async function POST({ params, request, locals }) {
  const b = await body(request);
  return reply(() => planDraftCreate(team(params.id), locals.user, b), 201);
}
