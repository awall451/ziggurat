import { reply } from '$lib/server/api.js';
import { team, waiting } from '$lib/server/mcpapi.js';

export const GET = ({ params, url }) => reply(() => waiting(team(params.id), { all: url.searchParams.get('all') === '1' }));
