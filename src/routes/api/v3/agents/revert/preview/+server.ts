import { previewRevertAgentEndpoint } from "#lib/api/v3/agentSessions.ts";
import { callOp } from "#lib/server/code/panel/errors.ts";
import { agentRoute } from "#lib/server/api/v3/agentRoute.ts";
import { apiMethodNotAllowed } from "#lib/server/api/v3/route.ts";

export const POST = agentRoute(previewRevertAgentEndpoint, async ({ link, body }) => {
	const { agentId: sessionId, messageId } = body;
	return callOp(() => link.sessionRevertPreview({ sessionId, messageId }));
});

export const fallback = apiMethodNotAllowed;
