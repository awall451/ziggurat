import { reply } from '$lib/server/api.js';
import { team, teamNotes } from '$lib/server/mcpapi.js';

export const GET = ({ params, url }) => reply(() => teamNotes(team(params.id), url.searchParams.get('path') || ''));
