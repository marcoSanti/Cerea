/**
 * Agent artifacts: the copy in Cerea of a file an agent showed with `show_user` (ADR 0150 item 3,
 * built on the file engine of ADR 0152).
 *
 * The copy is made when the user first opens the card or the panel, never when the agent shows the
 * file. This module is the policy around `copyFromMachine`: which files are copied and how big,
 * the per-session caps, which files of a page go with it, one version per turn, and what a version
 * says about itself. The bytes, the registry and the ticket stay the engine's.
 */
import type { ObjectId } from "mongodb";

import { OpError } from "#lib/types/machineProtocol.ts";
import type {
	FileManifestEntry,
	FileScope,
	FileVersion,
	RegisteredFile,
} from "#lib/types/FileRegistry.ts";
import { MANIFEST_MAX_BYTES, MANIFEST_MAX_FILES } from "#lib/types/FileRegistry.ts";
import { isSecretPath } from "#lib/utils/pageBundle.ts";
import {
	AGENT_COPY_DOCUMENT_MAX,
	AGENT_COPY_IMAGE_MAX,
	AGENT_COPY_MAX_BYTES,
	AGENT_COPY_MAX_COPIES,
	AGENT_COPY_TEXT_MAX,
	copyCapOf,
	copyClassOf,
	isPageKind,
	isPresentedKind,
} from "#lib/utils/agentCopy.ts";
import {
	copyFromMachine,
	pushFromMachine,
	type CopyFromMachineInput,
	type TransferGate,
	type TransferLink,
} from "./agentFiles";
import {
	findFile,
	InvalidManifestError,
	releaseScopeUsage,
	reserveScopeUsage,
	validRelPath,
} from "./fileRegistry";

export {
	AGENT_COPY_DOCUMENT_MAX,
	AGENT_COPY_IMAGE_MAX,
	AGENT_COPY_MAX_BYTES,
	AGENT_COPY_MAX_COPIES,
	AGENT_COPY_TEXT_MAX,
	copyCapOf,
	copyClassOf,
	isPageKind,
	isPresentedKind,
};

export type NotKeptReason = "unsupported" | "too_large" | "cap";

export type CopyOutcome =
	| { copied: true; file: RegisteredFile; version: FileVersion; added: boolean }
	| { copied: false; reason: NotKeptReason };

export interface CopyShownInput {
	userId: ObjectId;
	deviceId: string;
	sessionId: string;
	workspaceId: string;
	/** Workspace-relative path of the shown file. */
	path: string;
	/** The `kind` the card shows it as (a `PresentedKind`). */
	kind: string;
	/** `PresentedFile.revision`: what the agent showed. */
	shownRevision: string;
	/** The `show_user` call. */
	callId: string;
	/** The assistant turn the call is in (one version per turn). */
	turn?: string;
	/** For a page: the workspace-relative files the page loaded (the client's list, checked here). */
	sources?: string[];
}

/**
 * The files of a page that may go with it: relative plain paths inside the shown file's folder,
 * never the shown file itself, never a secret path (`isSecretPath`, the rule the bundler already
 * applies, and galopin refuses them again), no repeats, at most `MANIFEST_MAX_FILES`.
 * Anything else is dropped rather than refused: the page then simply loads without it.
 */
export function pageSources(path: string, sources: unknown): string[] {
	if (!Array.isArray(sources)) return [];
	const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
	const out: string[] = [];
	const seen = new Set<string>([path]);
	for (const s of sources) {
		if (typeof s !== "string" || seen.has(s)) continue;
		if (!validRelPath(s) || !s.startsWith(dir) || isSecretPath(s)) continue;
		seen.add(s);
		out.push(s);
		if (out.length >= MANIFEST_MAX_FILES) break;
	}
	return out;
}

/** The copy the card has been made for already (no budget is spent on it again). */
function existingCopy(file: RegisteredFile | null, input: CopyShownInput): FileVersion | undefined {
	return file?.versions.find(
		(v) => v.callId === input.callId && v.shownRevision === input.shownRevision
	);
}

/**
 * Copy a shown file into Cerea as a version of its agent artifact. Returns `copied: false` with a
 * reason when the file stays a reference (not a kind that is copied, over its cap, or the session
 * is at its caps); a machine that cannot be reached, a refusal and a ticket failure throw.
 */
export async function copyShownFile(
	link: Pick<TransferLink, "filesPush">,
	input: CopyShownInput,
	gate?: TransferGate
): Promise<CopyOutcome> {
	const klass = copyClassOf(input.path, input.kind);
	if (!klass) return { copied: false, reason: "unsupported" };
	const scope: FileScope = {
		kind: "agentSession",
		deviceId: input.deviceId,
		sessionId: input.sessionId,
	};
	const earlier = await findFile(input.userId, scope, input.path);
	const done = existingCopy(earlier, input);
	if (earlier && done) return { copied: true, file: earlier, version: done, added: false };

	const cap = copyCapOf(klass);
	const sources = isPageKind(input.path, input.kind) ? pageSources(input.path, input.sources) : [];
	// A page is one copy; its bytes are reserved at the page's bound and handed back down to what
	// was really stored.
	const reserveBytes = sources.length > 0 ? MANIFEST_MAX_BYTES : cap;
	const reserved = await reserveScopeUsage(
		input.userId,
		scope,
		{ copies: 1, bytes: reserveBytes },
		{ copies: AGENT_COPY_MAX_COPIES, bytes: AGENT_COPY_MAX_BYTES }
	);
	if (!reserved) return { copied: false, reason: "cap" };
	try {
		const base: CopyFromMachineInput = {
			userId: input.userId,
			deviceId: input.deviceId,
			sessionId: input.sessionId,
			workspaceId: input.workspaceId,
			path: input.path,
			maxBytes: cap,
			author: "agent",
			...(input.turn ? { turn: input.turn } : {}),
			shownRevision: input.shownRevision,
			callId: input.callId,
			replaceSameTurn: true,
		};
		const files: FileManifestEntry[] = [];
		let storedFiles = 0;
		// A page's files go first, within what the page bound leaves after the page's own cap
		// (the page is a text file, at most `AGENT_COPY_TEXT_MAX`).
		let room = MANIFEST_MAX_BYTES - cap;
		for (const rel of sources) {
			if (room <= 0) break;
			try {
				const pushed = await pushFromMachine(link, { ...base, path: rel, maxBytes: room }, gate);
				files.push({ relPath: rel, sha256: pushed.sha256, size: pushed.size });
				storedFiles += pushed.size;
				room -= pushed.size;
			} catch (err) {
				// A file the machine will not give (gone, refused, too big) is left out: the page
				// then loads without it, as it does from the computer. A machine that cannot be
				// reached ends the copy.
				if (err instanceof OpError && (err.code === "unavailable" || err.code === "backend"))
					throw err;
			}
		}
		const outcome = await copyFromMachine(
			link,
			{ ...base, ...(files.length ? { files } : {}) },
			gate
		);
		// What was reserved above what was stored is handed back (the cap counts bytes kept).
		// The same bytes as the latest version are no new copy: all of it is handed back.
		const over = outcome.added ? reserveBytes - (outcome.version.size + storedFiles) : reserveBytes;
		const copies = outcome.added ? 0 : 1;
		if (over > 0 || copies > 0)
			await releaseScopeUsage(input.userId, scope, { copies, bytes: Math.max(over, 0) });
		return { copied: true, ...outcome };
	} catch (err) {
		await releaseScopeUsage(input.userId, scope, { copies: 1, bytes: reserveBytes }).catch(
			() => undefined
		);
		if (err instanceof OpError && err.code === "too_large")
			return { copied: false, reason: "too_large" };
		if (err instanceof InvalidManifestError) return { copied: false, reason: "too_large" };
		throw err;
	}
}

/** One version as the browser sees it: no digests of machine files beyond Cerea's own. */
export interface AgentVersionDto {
	sha256: string;
	size: number;
	mime: string;
	author: "agent";
	turn?: string;
	at: string;
	revision?: string;
	shownRevision?: string;
	callId?: string;
	/** True when Cerea read a revision other than the one the agent showed. */
	changedSinceShown: boolean;
	files?: { relPath: string; size: number }[];
}

export interface AgentArtifactDto {
	id: string;
	path: string;
	versions: AgentVersionDto[];
}

export function toAgentArtifactDto(file: RegisteredFile): AgentArtifactDto {
	return {
		id: file._id.toHexString(),
		path: file.path,
		versions: file.versions.map((v) => ({
			sha256: v.sha256,
			size: v.size,
			mime: v.mime,
			author: "agent" as const,
			...(v.turn ? { turn: v.turn } : {}),
			at: v.at.toISOString(),
			...(v.revision ? { revision: v.revision } : {}),
			...(v.shownRevision ? { shownRevision: v.shownRevision } : {}),
			...(v.callId ? { callId: v.callId } : {}),
			changedSinceShown:
				v.revision !== undefined && v.shownRevision !== undefined && v.revision !== v.shownRevision,
			...(v.files?.length
				? { files: v.files.map((f) => ({ relPath: f.relPath, size: f.size })) }
				: {}),
		})),
	};
}
