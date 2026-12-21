/**
 * Agent artifacts: the copy in Cerea of a file an agent showed with `show_user` (ADR 0150 item 3,
 * built on the file engine of ADR 0152).
 *
 * The copy is made when the user first opens the card or the panel, never when the agent shows the
 * file. This module is the policy around `copyFromMachine`: which files are copied and how big,
 * the per-session caps, which files of a page go with it, one version per turn, and what a version
 * says about itself. The bytes, the registry and the ticket stay the engine's.
 */
import type { OwnerKey } from "#lib/types/OwnerKey.ts";

import { logger } from "#lib/server/logger.ts";
import { OpError } from "#lib/types/machineProtocol.ts";
import type { HistoryPage, Part, SyncResult } from "#lib/types/machineProtocol.ts";
import { isSessionAlreadyGone } from "#lib/server/code/sessionRemoval.ts";
import { normalizePresented } from "#lib/utils/presentedFile.ts";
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
	callIdsOf,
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
	scopeUsage,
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
	userId: OwnerKey;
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
function existingCopy(
	file: RegisteredFile | null,
	input: { callId: string }
): FileVersion | undefined {
	return file?.versions.find((v) => callIdsOf(v).includes(input.callId));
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
	// A secret path is never copied (galopin refuses it again; this is the first line).
	if (!klass || isSecretPath(input.path)) return { copied: false, reason: "unsupported" };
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
	let outcome: Awaited<ReturnType<typeof copyFromMachine>>;
	let storedFiles = 0;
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
		outcome = await copyFromMachine(link, { ...base, ...(files.length ? { files } : {}) }, gate);
	} catch (err) {
		await releaseScopeUsage(input.userId, scope, { copies: 1, bytes: reserveBytes }).catch(
			() => undefined
		);
		if (err instanceof OpError && err.code === "too_large")
			return { copied: false, reason: "too_large" };
		if (err instanceof InvalidManifestError) return { copied: false, reason: "too_large" };
		throw err;
	}
	// What was reserved above what was stored is handed back (the cap counts bytes kept). The same
	// bytes as the latest version are no new copy: all of it is handed back. This is outside the
	// try above, so a failure here cannot hand the whole reservation back a second time.
	const over = outcome.added ? reserveBytes - (outcome.version.size + storedFiles) : reserveBytes;
	const copies = outcome.added ? 0 : 1;
	if (over > 0 || copies > 0)
		await releaseScopeUsage(input.userId, scope, { copies, bytes: Math.max(over, 0) }).catch(
			(err) => logger.warn({ err }, "agent_copy_release_failed")
		);
	return { copied: true, ...outcome };
}

/** What checking a show asks of the machine (`MachineLink` has all of it). */
export interface ShowLink {
	sessionGet(args: { sessionId: string }): Promise<{ session: { workspaceId: string } }>;
	sessionSync(args: { sessionId: string; limit?: number }): Promise<SyncResult>;
	sessionHistory(args: { sessionId: string; before: string; limit: number }): Promise<HistoryPage>;
}

/** The newest messages read first, then older pages, so a show is looked for in at most this many. */
const SHOW_SYNC_LIMIT = 100;
const SHOW_HISTORY_PAGES = 4;

/** What the machine's own transcript says about a show: never the browser's word. */
export interface VerifiedShow {
	kind: string;
	shownRevision: string;
	/** The machine's id of the assistant message the call is in. */
	turn: string;
}

/** The tool whose completed call shows a file (galopin's `show_user`). */
const SHOW_TOOL = "show_user";

function showIn(
	messages: { message: { id: string }; parts: Part[] }[],
	callId: string,
	path: string
): VerifiedShow | null {
	for (const { message, parts } of messages) {
		for (const part of parts ?? []) {
			if (part.type !== "tool" || part.tool !== SHOW_TOOL || part.callId !== callId) continue;
			if (part.status !== "completed") continue;
			const shown = normalizePresented(part.presented, callId);
			if (shown && shown.path === path)
				return { kind: shown.kind, shownRevision: shown.revision, turn: message.id };
		}
	}
	return null;
}

/**
 * Confirm on the machine that this session exists in this workspace and that `callId` is a
 * completed `show_user` call of it that showed `path` (read from the session's transcript, the
 * newest `SHOW_SYNC_LIMIT` messages and a few older pages: bounded). Null when it cannot be found.
 * A machine that cannot be reached throws, as everywhere else.
 */
export async function verifyShow(
	link: ShowLink,
	q: { sessionId: string; workspaceId: string; path: string; callId: string }
): Promise<VerifiedShow | null> {
	try {
		const { session } = await link.sessionGet({ sessionId: q.sessionId });
		if (session.workspaceId !== q.workspaceId) return null;
		const synced = await link.sessionSync({ sessionId: q.sessionId, limit: SHOW_SYNC_LIMIT });
		if (!("snapshot" in synced)) return null;
		const { snapshot } = synced;
		const found = showIn(snapshot.messages ?? [], q.callId, q.path);
		if (found) return found;
		let before = snapshot.hasMore ? snapshot.before : undefined;
		for (let page = 0; before && page < SHOW_HISTORY_PAGES; page++) {
			const older = await link.sessionHistory({
				sessionId: q.sessionId,
				before,
				limit: SHOW_SYNC_LIMIT,
			});
			const hit = showIn(older.messages ?? [], q.callId, q.path);
			if (hit) return hit;
			before = older.hasMore && older.before && older.before !== before ? older.before : undefined;
		}
		return null;
	} catch (err) {
		// A session the machine does not know, or a machine that cannot page: not a show.
		if (isSessionAlreadyGone(err) || (err instanceof OpError && err.code === "unsupported"))
			return null;
		throw err;
	}
}

export type VerifiedCopyOutcome = CopyOutcome | { copied: false; reason: "not_shown" };

/**
 * `copyShownFile` for a request from the browser, which is trusted for nothing but the names of the
 * session, workspace, path and call: the kind, the revision shown and the turn are read from the
 * machine's own record of the show (`verifyShow`). A copy already made for the call needs no machine.
 */
export async function copyVerifiedShow(
	link: ShowLink & Pick<TransferLink, "filesPush">,
	input: Omit<CopyShownInput, "kind" | "shownRevision" | "turn">,
	gate?: TransferGate
): Promise<VerifiedCopyOutcome> {
	const scope: FileScope = {
		kind: "agentSession",
		deviceId: input.deviceId,
		sessionId: input.sessionId,
	};
	const earlier = await findFile(input.userId, scope, input.path);
	const done = existingCopy(earlier, input);
	if (earlier && done) return { copied: true, file: earlier, version: done, added: false };
	// A scope already at a cap keeps nothing more: answer before the machine is asked (verifyShow
	// is up to 6 machine ops). copyShownFile's reservation still decides the exact case.
	const used = await scopeUsage(input.userId, scope);
	if (used.copies >= AGENT_COPY_MAX_COPIES || used.bytes >= AGENT_COPY_MAX_BYTES)
		return { copied: false, reason: "cap" };
	const shown = await verifyShow(link, input);
	if (!shown) return { copied: false, reason: "not_shown" };
	return copyShownFile(link, { ...input, ...shown }, gate);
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
	/** Every show this copy stands for (the same bytes shown again are no new version). */
	callIds?: string[];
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
			...(callIdsOf(v).length ? { callIds: callIdsOf(v) } : {}),
			changedSinceShown:
				v.revision !== undefined && v.shownRevision !== undefined && v.revision !== v.shownRevision,
			...(v.files?.length
				? { files: v.files.map((f) => ({ relPath: f.relPath, size: f.size })) }
				: {}),
		})),
	};
}
