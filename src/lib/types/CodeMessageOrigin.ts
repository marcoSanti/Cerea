import type { ObjectId } from "mongodb";
import type { User } from "./User";

/**
 * Who wrote a prompt Cerea sent to a coding-agent session (ADR 0156), keyed by the `clientMessageId`
 * the machine echoes on the user message it creates. Never the text: only which kind of sender it
 * was, so the reviewer of that session can tell the user's own words from a model's.
 *
 * - `typed`: the user in the composer, a fork or handoff prompt, or a slash command they ran.
 * - `schedule`: a schedule's run, whose current prompt a person wrote.
 * - `schedule-model`: a schedule's run whose prompt the chat assistant or an agent wrote (`writer`).
 * - `chat`: the chat model, through `agent_start` or `agent_send` (`conversationId` when known).
 */
export type PromptOrigin = "typed" | "schedule" | "schedule-model" | "chat";

export interface CodeMessageOriginRow {
	_id: ObjectId;
	userId: User["_id"];
	deviceId: string;
	sessionId: string;
	clientMessageId: string;
	origin: PromptOrigin;
	/** Who wrote a `schedule-model` prompt. */
	writer?: "chat" | "agent";
	/** The chat behind a `chat` prompt. */
	conversationId?: ObjectId;
	at: Date;
}
