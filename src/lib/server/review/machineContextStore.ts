/**
 * The real records behind `machineContext.ts` (ADR 0156): the prompt origins Cerea stored when it
 * sent each prompt, the chat that started or last prompted a session, and a conversation's current
 * branch with each message's stamped origin.
 */
import type { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { lastChatOf, originsOf } from "#lib/server/code/messageOrigins.ts";
import { buildSubtree } from "#lib/utils/tree/buildSubtree.ts";
import type { Message } from "#lib/types/Message.ts";
import type { UserMessageInput } from "./context";
import type { ContextStore } from "./machineContext";
import { userMessagesOf } from "./runHistory";

/**
 * The user messages on a conversation's current branch: the path from the root to its newest
 * message, as `buildSubtree` builds the prompt. Only the fields part 1 reads are fetched.
 */
export async function branchMessagesOf(
	userId: ObjectId,
	conversationId: ObjectId
): Promise<UserMessageInput[]> {
	const conv = await collections.conversations.findOne(
		{ _id: conversationId, userId },
		{
			projection: {
				rootMessageId: 1,
				"messages.id": 1,
				"messages.ancestors": 1,
				"messages.from": 1,
				"messages.content": 1,
				"messages.origin": 1,
				"messages.createdAt": 1,
			},
		}
	);
	const last = conv?.messages?.at(-1);
	if (!conv || !last) return [];
	return userMessagesOf(
		buildSubtree(conv as { messages: Message[]; rootMessageId?: string }, last.id)
	);
}

export const realContextStore: ContextStore = {
	origins: originsOf,
	chatOf: async (userId, deviceId, sessionId) => {
		const row = await collections.agentSessionChats.findOne(
			{ userId, deviceId, sessionId },
			{ projection: { conversationId: 1 } }
		);
		return row?.conversationId ?? (await lastChatOf(userId, deviceId, sessionId));
	},
	branchMessages: branchMessagesOf,
};
