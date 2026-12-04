import { reply } from '$lib/server/api.js';
import { team, planning } from '$lib/server/mcpapi.js';

export const GET = ({ params, url }) => reply(() => planning(team(params.id), { limit: url.searchParams.get('limit') }));
