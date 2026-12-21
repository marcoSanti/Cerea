/**
 * Copies between an agent machine and Cerea (ADR 0152 step 1, the first user of ADR 0150).
 *
 * Both directions are the same three steps: mint a ticket, hand its secret to the machine with
 * one op over the link (`files.push` / `files.pull`), and check the outcome against what Cerea
 * itself holds. The bytes never ride the link; the digest the machine reports is only compared
 * with the one Cerea computed while it stored them.
 */
import { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import { OpError } from "#lib/types/machineProtocol.ts";
import type { FileEntry } from "#lib/types/machineProtocol.ts";
import type { FileAuthor, FileVersion, RegisteredFile } from "#lib/types/FileRegistry.ts";
import { mintDownloadTicket, mintUploadTicket, TICKET_MAX_BYTES } from "./tickets";
import { getFile, registerVersion } from "./fileRegistry";

/** The two machine ops the transfer needs (`MachineLink` has both). */
export interface TransferLink {
	filesPush(args: {
		workspaceId: string;
		path: string;
		ticket: string;
		maxBytes: number;
	}): Promise<{ sha256: string; size: number; revision: string }>;
	filesPull(args: {
		workspaceId: string;
		path: string;
		ticket: string;
		sha256: string;
		size: number;
		ifRevision: string | null;
	}): Promise<{ entry: FileEntry; sha256: string; size: number }>;
}

export interface CopyFromMachineInput {
	userId: ObjectId;
	deviceId: string;
	sessionId: string;
	workspaceId: string;
	/** Workspace-relative path on the machine. */
	path: string;
	mime?: string;
	/** At most `TICKET_MAX_BYTES` (50 MiB); the caller's own, smaller cap for the kind of file goes here. */
	maxBytes?: number;
	author?: FileAuthor;
	turn?: string;
	/** The revision the agent showed, to say "changed since shown" later. */
	shownRevision?: string;
}

/** Copy one file of an agent session into Cerea and register it as a version. */
export async function copyFromMachine(
	link: Pick<TransferLink, "filesPush">,
	input: CopyFromMachineInput
): Promise<{ file: RegisteredFile; version: FileVersion; added: boolean }> {
	const maxBytes = Math.min(input.maxBytes ?? TICKET_MAX_BYTES, TICKET_MAX_BYTES);
	const ticket = await mintUploadTicket({
		userId: input.userId,
		deviceId: input.deviceId,
		sessionId: input.sessionId,
		maxSize: maxBytes,
	});
	const answer = await link.filesPush({
		workspaceId: input.workspaceId,
		path: input.path,
		ticket: ticket.ticket,
		maxBytes,
	});
	const row = await collections.transferTickets.findOne({ _id: new ObjectId(ticket.id) });
	const up = row?.upload;
	if (!up || up.status !== "complete" || !up.sha256) {
		throw new OpError("unavailable", "The machine did not finish the upload.");
	}
	// Cerea's digest is the truth; the machine's is a check on the transfer.
	if (answer.sha256.toLowerCase() !== up.sha256 || answer.size !== up.size) {
		throw new OpError("backend", "The copy does not match the file the machine read.");
	}
	const version: FileVersion = {
		sha256: up.sha256,
		size: up.size,
		mime: input.mime ?? up.mime ?? "application/octet-stream",
		author: input.author ?? "agent",
		...(input.turn ? { turn: input.turn } : {}),
		at: new Date(),
		revision: answer.revision,
	};
	const { file, added } = await registerVersion({
		userId: input.userId,
		scope: { kind: "agentSession", deviceId: input.deviceId, sessionId: input.sessionId },
		path: input.path,
		provenance: {
			kind: "machine",
			deviceId: input.deviceId,
			sessionId: input.sessionId,
			workspaceId: input.workspaceId,
			path: input.path,
			...(input.shownRevision ? { shownRevision: input.shownRevision } : {}),
		},
		version,
	});
	return { file, version, added };
}

export interface CopyToMachineInput {
	userId: ObjectId;
	fileId: ObjectId;
	/** Which version; the latest when omitted. */
	sha256?: string;
	deviceId: string;
	sessionId?: string;
	workspaceId: string;
	path: string;
	/** The revision the file must still be at on the machine; `null`: it must not exist yet. */
	ifRevision: string | null;
}

/** Write a registered version to a path of an agent session, unless the file changed meanwhile (`conflict`). */
export async function copyToMachine(
	link: Pick<TransferLink, "filesPull">,
	input: CopyToMachineInput
): Promise<{ entry: FileEntry; sha256: string; size: number }> {
	const file = await getFile(input.userId, input.fileId);
	const version = input.sha256
		? file?.versions.find((v) => v.sha256 === input.sha256)
		: file?.versions.at(-1);
	if (!file || !version) throw new OpError("not_found", "No such file version.");
	const ticket = await mintDownloadTicket({
		userId: input.userId,
		deviceId: input.deviceId,
		sessionId: input.sessionId,
		sha256: version.sha256,
		mime: version.mime,
	});
	if (!ticket) throw new OpError("not_found", "The file's bytes are gone.");
	const answer = await link.filesPull({
		workspaceId: input.workspaceId,
		path: input.path,
		ticket: ticket.ticket,
		sha256: version.sha256,
		size: version.size,
		ifRevision: input.ifRevision,
	});
	if (answer.sha256.toLowerCase() !== version.sha256) {
		throw new OpError("backend", "The machine wrote different bytes than it was sent.");
	}
	return answer;
}
