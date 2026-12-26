import { detachAgentEndpoint, listAgentConversationsEndpoint } from "#lib/api/v3/agentSessions.ts";
import { agentRoute, requireAgents } from "#lib/server/api/v3/agentRoute.ts";
import { listAgentConversations } from "#lib/server/api/v3/agentSessions.ts";
import { ApiProblem } from "#lib/server/api/v3/problem.ts";
import { apiMethodNotAllowed, apiRoute } from "#lib/server/api/v3/route.ts";
import { detachSession } from "#lib/server/code/ownedSessions.ts";
import { callOp } from "#lib/server/code/panel/errors.ts";
import { listSessions } from "#lib/server/code/panel/sessions.ts";

export const GET = apiRoute(
	listAgentConversationsEndpoint,
	({ locals, query }) => listAgentConversations(locals, query),
	{ before: requireAgents }
);

export const DELETE = agentRoute(
	detachAgentEndpoint,
	async ({ device, deviceId, link, query: { agentId } }) => {
		const done = await callOp(() =>
			detachSession(device.userId, deviceId, agentId, async () => ({
				sessions: (await listSessions(link)).sessions,
				machine: device.name,
			}))
		);
		if (!done) throw new ApiProblem("not_found", "That session belongs to no chat.");
		return undefined;
	}
);

export const fallback = apiMethodNotAllowed;
