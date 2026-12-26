import type { ObjectId } from "mongodb";
import type { OwnerKey } from "./OwnerKey";

/**
 * A coding-agent session still to be deleted because the chat that owned it was deleted
 * (`server/code/sessionRemovals.ts`). One row per (user, machine, session). Until it is gone the
 * session is hidden. Gone with the computer and with the account.
 */
export interface AgentSessionRemoval {
	_id: ObjectId;
	userId: OwnerKey;
	deviceId: string;
	sessionId: string;
	title: string;
	/** The deleted chat that owned it. */
	conversationId: ObjectId;
	queuedAt: Date;
	/** Tries made while the computer was online. */
	attempts: number;
	/** When the row is due and, while an instance works on it, its lease. */
	nextTryAt: Date;
	/** The computer was offline at the first try: the id may have been given to a new session. */
	waited?: boolean;
}
