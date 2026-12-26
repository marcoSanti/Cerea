import type { ObjectId } from "mongodb";
import type { OwnerKey } from "./OwnerKey";

/**
 * A command the user allowed on a card of a coding-agent session (ADR 0156), so that the reviewer
 * of the same session can be told. Only commands, never one that names a secret.
 */
export interface CodeApprovalRow {
	_id: ObjectId;
	userId: OwnerKey;
	deviceId: string;
	/** The session that asked (a sub-agent's own id when it did). */
	sessionId: string;
	requestId: string;
	/** Spaces collapsed, line breaks kept (`review/approvals.ts`). */
	command: string;
	decision: "once" | "always";
	at: Date;
}
