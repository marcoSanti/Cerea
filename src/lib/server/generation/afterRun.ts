import type { ObjectId } from "mongodb";
import { logger } from "#lib/server/logger.ts";
import { deliver, type WaitingSender } from "#lib/server/generation/waitingMessages.ts";

/**
 * A run of this chat ended. What the user sent meanwhile goes first; then the chat is picked up if
 * that was waiting for the reply to end (`code/chatWake.ts`). Not right after a Stop, when the user
 * is likely about to write: the wake looks again by itself. Never throws.
 */
export async function afterRun(
	conversationId: ObjectId,
	replyId: string,
	o: { stopped: boolean; sender?: WaitingSender }
): Promise<void> {
	await deliver(conversationId, o.sender);
	if (o.stopped) return;
	try {
		// Loaded when used: a wake runs its turn through the pipeline, which calls this.
		const { wakeAfterReply } = await import("#lib/server/code/chatWake.ts");
		await wakeAfterReply(conversationId, replyId);
	} catch (err) {
		logger.warn({ err: String(err) }, "chat_wake_after_reply_failed");
	}
}
