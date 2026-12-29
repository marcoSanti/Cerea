import { listStartedAgentsEndpoint } from "#lib/api/v3/agentSessions.ts";
import { requireAgents } from "#lib/server/api/v3/agentRoute.ts";
import { listStartedAgents } from "#lib/server/api/v3/agentSessions.ts";
import { apiMethodNotAllowed, apiRoute } from "#lib/server/api/v3/route.ts";

export const GET = apiRoute(
	listStartedAgentsEndpoint,
	({ locals, query }) => listStartedAgents(locals, query),
	{ before: requireAgents }
);
export const fallback = apiMethodNotAllowed;
