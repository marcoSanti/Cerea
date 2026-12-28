/**
 * Saving a file of the chat into a folder shared from the user's computer (the built-in
 * `cerea-files` connector, ADR 0177): what Cerea decides itself instead of leaving it to the model.
 *
 * - A `$file` content of `write_file` is sent as base64, whatever the model wrote, up to 30 MB.
 *   A galopin without `sharedFileSave` would write base64 as text, so it gets UTF-8 text of up to
 *   1 MB or nothing.
 * - The revision of each file the chat read or wrote is kept on the conversation and sent with
 *   `write_file`, so a file changed outside the chat is refused by galopin, not replaced. Sub-agents
 *   keep and send them too.
 * - A call that replaced a file names the copy the computer kept (`cerea/undo`): the conversation
 *   keeps which computer has it, and the call's result carries it for the Undo line.
 *
 * `prepareSharedFolderCall` goes before every connector call and `recordSharedFolderCall` after it:
 * for any other server they only resolve file references, and do nothing. The connector is
 * recognised by its machine address, never by its name, which a remote connector may also carry.
 */
import { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import {
	isFileReference,
	resolveFileReferences,
	type FileRefContext,
	type FileRefResult,
} from "#lib/server/textGeneration/mcp/fileReferences.ts";
import type { FileUndo } from "#lib/types/Tool.ts";
import { FILES_CONNECTOR_NAME, parseLocalServerUrl } from "./localUrl";

/** The largest file of the chat saved to a computer: what `cerea-files` reads a document up to. */
export const MAX_SHARED_FILE_BYTES = 30 * 1024 * 1024;
/** What a galopin without `sharedFileSave` can be sent: UTF-8 text of its old write limit. */
export const MAX_OLDER_TEXT_BYTES = 1024 * 1024;
/** The most files a conversation keeps a revision of; the oldest go first. */
export const MAX_FOLDER_FILES = 500;
/** The most replacements a conversation can still undo; the oldest go first. */
export const MAX_FOLDER_UNDOS = 500;
/** An id `cerea-files` gives a kept copy: 128 bits, in hex. */
export const UNDO_ID = /^[0-9a-f]{32}$/;

export const OLDER_COMPUTER_REFUSAL =
	"This computer runs an older version of galopin or the Cerea app, which can only save text files " +
	"of up to 1 MB. Nothing was saved. Tell the user to update it on the Computers page, or to " +
	"download the file from the chat.";

interface Server {
	url: string;
}

/** The computer of a `cerea-files` server, or null for any other server. */
function sharedFilesDevice(server: Server): string | null {
	const ref = parseLocalServerUrl(server.url);
	return ref && ref.server === FILES_CONNECTOR_NAME ? ref.deviceId : null;
}

/**
 * One spelling for the many a path has: `.`, `..` and doubled slashes removed, Unicode composed,
 * case folded, and on a Windows path `\` read as `/`. Two files that differ only in case share a
 * key on Linux: the cost is a refused save until the file is read again, never a silent replace.
 */
export function folderFileKey(path: string): string {
	const windows = /^([a-z]:[\\/]|\\\\)/i.test(path);
	const parts: string[] = [];
	for (const segment of (windows ? path.replace(/\\/g, "/") : path).split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") parts.pop();
		else parts.push(segment);
	}
	return `/${parts.join("/")}`.normalize("NFC").toLowerCase();
}

async function canSaveAnyFile(deviceId: string): Promise<boolean> {
	const device = await collections.codeDevices.findOne(
		{ _id: new ObjectId(deviceId) },
		{ projection: { "machine.capabilities": 1 } }
	);
	return device?.machine?.capabilities?.sharedFileSave === true;
}

async function recordedRevision(
	conversationId: ObjectId,
	deviceId: string,
	path: string
): Promise<string | undefined> {
	const key = folderFileKey(path);
	const row = await collections.conversations.findOne(
		{ _id: conversationId },
		{ projection: { folderFiles: 1 } }
	);
	return row?.folderFiles?.find((f) => f.deviceId === deviceId && f.path === key)?.revision;
}

/** The arguments to send: file references resolved, and for a save what Cerea decides. */
export async function prepareSharedFolderCall(
	server: Server,
	tool: string,
	args: Record<string, unknown>,
	ctx: FileRefContext | undefined,
	/** The conversation that keeps the revisions, also where its files cannot be referenced. */
	conversationId: ObjectId | undefined = ctx?.conversationId
): Promise<FileRefResult> {
	const deviceId = sharedFilesDevice(server);
	if (!deviceId || tool !== "write_file") return resolveFileReferences(args, ctx);
	try {
		return await prepareSave(deviceId, args, ctx, conversationId);
	} catch (err) {
		// Without the record or the computer's version, sending could replace or corrupt a file.
		logger.warn({ err: String(err) }, "shared_file_save_not_checked");
		return {
			ok: false,
			error: "The file could not be checked before saving, so nothing was saved. Try again.",
		};
	}
}

/**
 * `write_file` declares its content as a string, so some models write the reference as JSON text.
 * Other connectors refuse that; here a text that is nothing but a reference means the file.
 */
function referenceIn(content: unknown): unknown {
	if (typeof content !== "string" || !/^\s*\{\s*"/.test(content) || content.length > 2000) {
		return content;
	}
	try {
		const parsed: unknown = JSON.parse(content);
		return isFileReference(parsed) ? parsed : content;
	} catch {
		return content;
	}
}

async function prepareSave(
	deviceId: string,
	args: Record<string, unknown>,
	ctx: FileRefContext | undefined,
	conversationId: ObjectId | undefined
): Promise<FileRefResult> {
	const sent = { ...args };
	if (conversationId && typeof sent.path === "string") {
		const revision = await recordedRevision(conversationId, deviceId, sent.path);
		if (revision) sent.revision = revision;
	}
	const content = referenceIn(sent.content);
	const reference = isFileReference(content);
	// Inline text goes as it is, to any version.
	if (!reference && sent.encoding !== "base64") return resolveFileReferences(sent, ctx);

	if (await canSaveAnyFile(deviceId)) {
		if (!reference) return resolveFileReferences(sent, ctx);
		sent.content = { ...content, encoding: "base64" };
		sent.encoding = "base64";
		return resolveFileReferences(sent, ctx, undefined, {
			maxBytes: MAX_SHARED_FILE_BYTES,
			maxTotalBytes: Math.ceil(MAX_SHARED_FILE_BYTES / 3) * 4,
		});
	}

	if (!reference) return { ok: false, error: OLDER_COMPUTER_REFUSAL };
	sent.content = { ...content, encoding: "utf8" };
	delete sent.encoding;
	const resolved = await resolveFileReferences(sent, ctx, undefined, {
		maxBytes: MAX_OLDER_TEXT_BYTES,
		maxTotalBytes: MAX_OLDER_TEXT_BYTES,
	});
	// Too large or not text for it; anything else (no such file, withheld) says itself.
	return !resolved.ok && resolved.reason ? { ok: false, error: OLDER_COMPUTER_REFUSAL } : resolved;
}

const strings = (value: unknown, ...keys: string[]): string[] | undefined => {
	if (!value || typeof value !== "object") return undefined;
	const found = keys.map((key) => (value as Record<string, unknown>)[key]);
	return found.every((v): v is string => typeof v === "string" && v !== "") ? found : undefined;
};

/** `$$this` is the file at one of these keys of this computer. */
const isAt = (deviceId: string, keys: string[]) => ({
	$and: [
		{ $eq: ["$$this.deviceId", { $literal: deviceId }] },
		{ $in: ["$$this.path", { $literal: keys }] },
	],
});

/** `$$this` is at this key of this computer, or below it. */
const isWithin = (deviceId: string, key: string) => ({
	$and: [
		{ $eq: ["$$this.deviceId", { $literal: deviceId }] },
		{
			$or: [
				{ $eq: ["$$this.path", { $literal: key }] },
				{ $eq: [{ $indexOfCP: ["$$this.path", { $literal: `${key}/` }] }, 0] },
			],
		},
	],
});

const KEPT = { $ifNull: ["$folderFiles", []] };

/**
 * Keeps what a successful call says it read, wrote or moved (the result's `_meta`, believed only
 * from the built-in connector), and answers the undo to put on its result when it replaced a file.
 * One atomic update each; a failure never fails the call.
 */
export async function recordSharedFolderCall(
	server: Server,
	meta: Record<string, unknown> | undefined,
	conversationId: ObjectId | undefined
): Promise<FileUndo | undefined> {
	const deviceId = sharedFilesDevice(server);
	if (!deviceId || !conversationId || !meta) return;
	const undo = await recordUndo(deviceId, meta["cerea/undo"], conversationId);
	try {
		const file = strings(meta["cerea/file"], "path", "revision");
		if (file && "previous" in (meta["cerea/file"] as object)) {
			// An edit, which starts from the file as it was on disk: only a record of that very
			// revision moves on. Any other is kept, so the next save is refused until a new read.
			const previous = (meta["cerea/file"] as Record<string, unknown>).previous;
			const [path, revision] = [folderFileKey(file[0]), file[1]];
			await collections.conversations.updateOne(
				{ _id: conversationId, "folderFiles.deviceId": deviceId },
				[
					{
						$set: {
							folderFiles: {
								$map: {
									input: KEPT,
									in: {
										$cond: [
											{
												$and: [
													isAt(deviceId, [path]),
													{ $eq: ["$$this.revision", { $literal: previous }] },
												],
											},
											{ $literal: { deviceId, path, revision } },
											"$$this",
										],
									},
								},
							},
						},
					},
				]
			);
		} else if (file) {
			const [path, revision] = [folderFileKey(file[0]), file[1]];
			await collections.conversations.updateOne({ _id: conversationId }, [
				{
					$set: {
						folderFiles: {
							$slice: [
								{
									$concatArrays: [
										{ $filter: { input: KEPT, cond: { $not: [isAt(deviceId, [path])] } } },
										{ $literal: [{ deviceId, path, revision }] },
									],
								},
								-MAX_FOLDER_FILES,
							],
						},
					},
				},
			]);
		}
		const moved = strings(meta["cerea/moved"], "from", "to");
		if (moved) {
			const [from, to] = moved.map(folderFileKey);
			// A folder takes the files below it along. What was kept at the destination, or below
			// it, is stale: a move never replaces anything.
			await collections.conversations.updateOne(
				{ _id: conversationId, "folderFiles.deviceId": deviceId },
				[
					{
						$set: {
							folderFiles: {
								$concatArrays: [
									{
										$filter: {
											input: KEPT,
											cond: { $not: [{ $or: [isWithin(deviceId, from), isWithin(deviceId, to)] }] },
										},
									},
									{
										$map: {
											input: { $filter: { input: KEPT, cond: isWithin(deviceId, from) } },
											in: {
												deviceId: "$$this.deviceId",
												path: {
													$concat: [
														{ $literal: to },
														{
															$substrCP: [
																"$$this.path",
																{ $strLenCP: { $literal: from } },
																{ $strLenCP: "$$this.path" },
															],
														},
													],
												},
												revision: "$$this.revision",
											},
										},
									},
								],
							},
						},
					},
				]
			);
		}
	} catch (err) {
		logger.warn({ err: String(err) }, "folder_files_write_failed");
	}
	return undo;
}

/**
 * After an undo, for a file the chat keeps no revision of: keeps the one the undone change had left,
 * which the file is no longer at, so that the next save is refused until the file is read. A record
 * there is stays as it is.
 */
export async function recordUndone(
	deviceId: string,
	meta: unknown,
	conversationId: ObjectId
): Promise<void> {
	const found = strings(meta, "path", "revision");
	if (!found) return;
	const [path, revision] = [folderFileKey(found[0]), found[1]];
	try {
		await collections.conversations.updateOne(
			{ _id: conversationId, folderFiles: { $not: { $elemMatch: { deviceId, path } } } },
			{
				$push: {
					folderFiles: { $each: [{ deviceId, path, revision }], $slice: -MAX_FOLDER_FILES },
				},
			}
		);
	} catch (err) {
		logger.warn({ err: String(err) }, "folder_files_write_failed");
	}
}

async function recordUndo(
	deviceId: string,
	meta: unknown,
	conversationId: ObjectId
): Promise<FileUndo | undefined> {
	const found = strings(meta, "id", "path");
	if (!found || !UNDO_ID.test(found[0])) return;
	const [id, path] = found;
	try {
		const { matchedCount } = await collections.conversations.updateOne(
			{ _id: conversationId },
			{
				$push: {
					folderUndos: { $each: [{ id, deviceId, undone: false }], $slice: -MAX_FOLDER_UNDOS },
				},
			}
		);
		return matchedCount ? { id, path } : undefined;
	} catch (err) {
		logger.warn({ err: String(err) }, "folder_undo_write_failed");
	}
}
