/**
 * The chat's Undo on a file a call replaced in a shared folder: the computer keeps the earlier file
 * and puts it back (`undo_change` of `cerea-files`, PROTOCOL.md §10.8). Which computer is read from
 * the conversation, never taken from the browser.
 */
import { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { callMcpTool } from "./httpClient";
import { FILES_CONNECTOR_NAME, UNDO_TOOL_NAME, localServerUrl } from "./localUrl";
import { recordUndone } from "./sharedFolderFiles";

/**
 * Why nothing was put back: the computer did not answer, the file changed again, the copy is gone,
 * the folder no longer allows changes or is not there now, or anything else.
 */
export type UndoFailure = "offline" | "changed" | "gone" | "folder" | "missing" | "failed";
export type UndoOutcome = { ok: true } | { ok: false; reason: UndoFailure };

const UNDO_TIMEOUT_MS = 60_000;
/** Presses in progress: a second one for the same change waits for the first one's answer. */
const running = new Map<string, Promise<UndoOutcome>>();

export function undoFileChange(input: {
	conversationId: ObjectId;
	userId: ObjectId;
	undoId: string;
}): Promise<UndoOutcome> {
	const key = `${input.conversationId}:${input.undoId}`;
	let pending = running.get(key);
	if (!pending) {
		pending = undo(input).finally(() => running.delete(key));
		running.set(key, pending);
	}
	return pending;
}

async function undo({
	conversationId,
	userId,
	undoId,
}: Parameters<typeof undoFileChange>[0]): Promise<UndoOutcome> {
	const row = await collections.conversations.findOne(
		{ _id: conversationId },
		{ projection: { folderUndos: 1 } }
	);
	const kept = row?.folderUndos?.find((u) => u.id === undoId);
	if (!kept) return { ok: false, reason: "gone" };
	if (kept.undone) return { ok: true };

	let response;
	try {
		response = await callMcpTool(
			{
				name: FILES_CONNECTOR_NAME,
				url: localServerUrl(userId.toString(), kept.deviceId, FILES_CONNECTOR_NAME),
			},
			UNDO_TOOL_NAME,
			{ id: undoId },
			{ forCerea: true, timeoutMs: UNDO_TIMEOUT_MS }
		);
	} catch (err) {
		logger.warn({ err: String(err) }, "folder_undo_unreachable");
		return { ok: false, reason: "offline" };
	}
	if (response.isError) {
		const code = response.meta?.["cerea/undo_error"];
		const reason =
			code === "changed" || code === "gone" || code === "folder" || code === "missing"
				? code
				: "failed";
		if (reason === "failed") logger.warn({ text: response.text }, "folder_undo_failed");
		return { ok: false, reason };
	}
	// A record of the file's revision stays as it was: the chat still has its own version, so its
	// next save is refused until it reads the file again. Without one, one is made to that end.
	await recordUndone(kept.deviceId, response.meta?.["cerea/replaced"], conversationId);
	await collections.conversations.updateOne(
		{ _id: conversationId, "folderUndos.id": undoId },
		{ $set: { "folderUndos.$.undone": true } }
	);
	return { ok: true };
}
