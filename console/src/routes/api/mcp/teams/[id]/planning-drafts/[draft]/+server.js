import { reply } from '$lib/server/api.js';
import { team, planDraftDelete } from '$lib/server/mcpapi.js';

export const DELETE = ({ params, locals }) => reply(() => planDraftDelete(team(params.id), locals.user, params.draft));
