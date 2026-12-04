import { reply } from '$lib/server/api.js';
import { team, pullNow } from '$lib/server/mcpapi.js';

// Copies the team's data from its VM now (rsync and ssh reads). Starts nothing on the team.
export const POST = ({ params }) => reply(() => pullNow(team(params.id)));
