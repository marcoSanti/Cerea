import { m } from "#lib/paraglide/messages.js";
import { apiV3, ApiV3Error } from "#lib/utils/apiV3.ts";
import { answeredReply } from "#lib/stores/answeredReply.ts";
import type { ElicitationAction, ElicitationValue } from "#lib/types/McpElicitation.ts";

/** The refusals that say nothing waits for the answer: closed, answered elsewhere, or gone. */
const CLOSED = new Set<string | undefined>(["no_longer_waiting", "already_answered", "not_found"]);

/** Answer an approval, a question or a form. The server carries the reply on. */
export async function sendElicitationAnswer({
	conversationId,
	elicitationId,
	action,
	content,
}: {
	conversationId: string;
	elicitationId: string;
	action: ElicitationAction;
	content?: Record<string, ElicitationValue>;
}): Promise<{ ok: true } | { ok: false; error: string; closed?: boolean }> {
	let answered: { messageId?: string };
	try {
		answered = await apiV3<{ messageId?: string }>(
			`/conversations/${encodeURIComponent(conversationId)}/approvals/${encodeURIComponent(elicitationId)}`,
			{ method: "POST", body: { action, ...(content ? { content } : {}) } }
		);
	} catch (err) {
		// The server's own sentence is shown; a lost connection has none.
		return {
			ok: false,
			error: err instanceof ApiV3Error ? err.message : m["chat.errors.answer_not_sent"](),
			...(err instanceof ApiV3Error && CLOSED.has(err.code) ? { closed: true } : {}),
		};
	}

	if (answered.messageId) {
		answeredReply.set({ conversationId, messageId: answered.messageId });
	}
	return { ok: true };
}
