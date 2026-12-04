import { reply } from '$lib/server/api.js';
import { team, cycles } from '$lib/server/mcpapi.js';

export const GET = ({ params, url }) =>
  reply(() => cycles(team(params.id), { limit: url.searchParams.get('limit'), chats: url.searchParams.get('chats') === '1' }));
