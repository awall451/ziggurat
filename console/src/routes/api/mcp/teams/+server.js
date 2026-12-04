import { reply } from '$lib/server/api.js';
import { teams } from '$lib/server/mcpapi.js';

// The MCP path: see lib/server/user.js (who may call) and lib/server/mcpapi.js (what it reads).
export const GET = ({ url }) => reply(() => teams({ hidden: url.searchParams.get('hidden') === '1' }));
