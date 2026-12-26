import type { ObjectId } from "mongodb";
import type { OwnerKey } from "./OwnerKey";

/**
 * A command the user allowed on a card of a coding-agent session (ADR 0156), so that the reviewer
 * of the same session can be told. A fingerprint of the command and the version numbers in it,
 * never the command; nothing for one that names a secret.
 */
export interface CodeApprovalRow {
	_id: ObjectId;
	userId: OwnerKey;
	deviceId: string;
	/** The session that asked (a sub-agent's own id when it did). */
	sessionId: string;
	/** The top-level session above it; `sessionId` itself when there is none. */
	rootId: string;
	requestId: string;
	/** sha256 of the command, its working directory and workspace (`review/approvals.ts`). */
	exact: string;
	/** The same with the versions taken out. */
	shape: string;
	/** The versions, in order. */
	versions: string[];
	decision: "once" | "always";
	at: Date;
}
