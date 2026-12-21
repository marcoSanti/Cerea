import type { ObjectId } from "mongodb";

/**
 * The file registry and the transfer tickets (ADR 0152, step 1).
 *
 * The registry, not the blob store, holds the references to bytes: a blob is
 * named `<owner>-<sha256>` (`blobs/contentAddressed.ts`) and a registry version
 * names it by that pair, so deleting a version releases the blob and one
 * mark-and-sweep over the registry collects the orphans.
 */

/** Where a registry entry lives. Step 1 has one scope kind; conversation and project come with step 3. */
export type FileScope = { kind: "agentSession"; deviceId: string; sessionId: string };

/** The key the unique index and every lookup use for a scope, so one index serves every kind. */
export function scopeKey(scope: FileScope): string {
	return `agent:${scope.deviceId}:${scope.sessionId}`;
}

export type FileAuthor = "assistant" | "agent" | "user";

/** One revision of a file's bytes. Oldest first in `RegisteredFile.versions`. */
export interface FileVersion {
	/** Computed by Cerea while it stored the bytes; never a client's claim. */
	sha256: string;
	size: number;
	mime: string;
	author: FileAuthor;
	/** The assistant turn the version belongs to (ADR 0135's one-version-per-turn rule), when it has one. */
	turn?: string;
	at: Date;
	/** The machine's revision (`dev:ino:size:mtime`) of the file when it was read, for a machine copy. */
	revision?: string;
}

/** Where a file came from. */
export type FileProvenance =
	| {
			/** Copied from a computer: the path is workspace-relative on that machine. */
			kind: "machine";
			deviceId: string;
			sessionId: string;
			workspaceId: string;
			path: string;
			/** The revision the agent showed (`show_user`), when that is what the copy was made for. */
			shownRevision?: string;
	  }
	| { kind: "upload" };

/** `fileRegistry`: one row per owner, scope and path. */
export interface RegisteredFile {
	_id: ObjectId;
	/** The owner. Blobs are never shared between owners. */
	userId: ObjectId;
	scope: FileScope;
	scopeKey: string;
	/** The file's path inside its scope (workspace-relative for an agent session), "/"-separated. */
	path: string;
	provenance: FileProvenance;
	versions: FileVersion[];
	createdAt: Date;
	updatedAt: Date;
}

export type TransferDirection = "upload" | "download";

export type StagedUploadStatus = "open" | "complete" | "failed";

/**
 * `transferTickets`: a ticket is short-lived, single-purpose and single-use. Only the hash of its
 * secret is stored. For an upload the row also holds the staged upload's state (a resumable
 * upload needs a place every replica can reach before the blob is complete), and its id is the
 * upload's id.
 */
export interface TransferTicket {
	_id: ObjectId;
	/** sha256 of the secret, hex. The secret is never stored and never logged. */
	tokenHash: string;
	userId: ObjectId;
	direction: TransferDirection;
	/** The machine the ticket was minted for, when one is involved. */
	deviceId?: string;
	sessionId?: string;
	/** The largest transfer the ticket allows, in bytes. */
	maxSize: number;
	/** Download only: the blob the ticket reads, bound by its digest and size. */
	sha256?: string;
	size?: number;
	mime?: string;
	createdAt: Date;
	expiresAt: Date;
	/** Set when the transfer completed (an upload's last byte stored, a download's last byte sent). */
	consumedAt?: Date;
	upload?: {
		/** Declared by the client in the creation request. */
		size: number;
		/** Bytes staged so far. */
		offset: number;
		status: StagedUploadStatus;
		/** A hash the client announced; checked against what Cerea computed, never trusted. */
		claimedSha256?: string;
		mime?: string;
		/** Set at completion: what Cerea computed over the bytes it stored. */
		sha256?: string;
	};
}

/** `transferChunks`: the staged bytes of an open upload, copied into the blob store at completion. */
export interface TransferChunk {
	_id: ObjectId;
	uploadId: ObjectId;
	userId: ObjectId;
	/** Offset of the first byte in the upload. */
	start: number;
	data: import("mongodb").Binary;
	expiresAt: Date;
}
