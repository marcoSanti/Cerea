/**
 * Who wrote each prompt Cerea sends to a coding-agent session (ADR 0156), stored in
 * `codeMessageOrigins` by the `clientMessageId` the machine echoes on the user message it creates
 * (PROTOCOL.md §7). Never the text, like the code audit (ADR 0090). The reviewer of that session's
 * permission asks counts a transcript message as the user's own words only when its id is recorded
 * here as `typed`, or `schedule` (a schedule whose current prompt a person wrote).
 *
 * Every site that sends a prompt or a command to a session records here, before the send: the machine's echo can then never get ahead of the record.
 * Deleted with the session, merged and erased with the account
 * (identity/userKeyedCollections), expired after 90 days.
 */
import { randomUUID } from "node:crypto";
import type { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import type { PromptOrigin } from "#lib/types/CodeMessageOrigin.ts";

export type { PromptOrigin };

/** What a send site says about the prompt it is about to send. */
export type PromptSource =
	| { origin: "typed" }
	| { origin: "schedule" }
	| { origin: "schedule-model"; writer: "chat" | "agent" }
	| { origin: "chat"; conversationId?: ObjectId };

export interface RecordedOrigin {
	origin: PromptOrigin;
	writer?: "chat" | "agent";
	conversationId?: ObjectId;
}

/** A fresh id for a prompt whose caller supplied none. */
export function mintMessageId(): string {
	return randomUUID();
}

/**
 * Records one prompt's origin. Best effort: a record that cannot be written leaves that message
 * out of the reviewer's view of the user's words (the safe side), and never stops the send.
 */
export async function recordPromptOrigin(
	where: { userId: ObjectId; deviceId: string; sessionId: string },
	clientMessageId: string,
	source: PromptSource
): Promise<void> {
	try {
		const set: Record<string, unknown> = { origin: source.origin, at: new Date() };
		const unset: Record<string, ""> = {};
		if (source.origin === "schedule-model") set.writer = source.writer;
		else unset.writer = "";
		if (source.origin === "chat" && source.conversationId)
			set.conversationId = source.conversationId;
		else unset.conversationId = "";
		// A re-sent id replaces what was there; `$unset` is never empty here.
		await collections.codeMessageOrigins.updateOne(
			{ ...where, clientMessageId },
			{ $set: set, $unset: unset },
			{ upsert: true }
		);
	} catch (err) {
		logger.warn({ err: String(err) }, "code: could not record a prompt's origin");
	}
}

/** The recorded origins among `ids`, by id. */
export async function originsOf(
	userId: ObjectId,
	deviceId: string,
	sessionId: string,
	ids: string[]
): Promise<Map<string, RecordedOrigin>> {
	const out = new Map<string, RecordedOrigin>();
	if (ids.length === 0) return out;
	const rows = await collections.codeMessageOrigins
		.find({ userId, deviceId, sessionId, clientMessageId: { $in: ids } })
		.toArray();
	for (const r of rows) {
		out.set(r.clientMessageId, {
			origin: r.origin,
			...(r.writer ? { writer: r.writer } : {}),
			...(r.conversationId ? { conversationId: r.conversationId } : {}),
		});
	}
	return out;
}

/** The newest chat that sent this session a prompt, from the origin records. */
export async function lastChatOf(
	userId: ObjectId,
	deviceId: string,
	sessionId: string
): Promise<ObjectId | null> {
	const row = await collections.codeMessageOrigins
		.find({ userId, deviceId, sessionId, origin: "chat", conversationId: { $exists: true } })
		.sort({ at: -1 })
		.limit(1)
		.next();
	return row?.conversationId ?? null;
}

/** The session is gone: so are its origin records. */
export async function deleteSessionOrigins(
	userId: ObjectId,
	deviceId: string,
	sessionId: string
): Promise<void> {
	await collections.codeMessageOrigins.deleteMany({ userId, deviceId, sessionId });
}
