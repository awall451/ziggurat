import { reply } from '$lib/server/api.js';
import { team, attach } from '$lib/server/mcpapi.js';

// One file for a message that is being written. The body is the raw file; ?name= is its name.
export async function POST({ params, request, url }) {
  const project = team(params.id);
  const data = Buffer.from(await request.arrayBuffer());
  return reply(() => attach(project, url.searchParams.get('name'), data), 201);
}
