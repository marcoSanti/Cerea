/**
 * Who wrote each prompt Cerea sends to a coding-agent session (ADR 0156), stored in
 * `codeMessageOrigins` by the `clientMessageId` the machine echoes on the user message it creates
 * (PROTOCOL.md §7). Never the text, like the code audit (ADR 0090). The reviewer of that session's
 * permission asks counts a transcript message as the user's own words only when its id is recorded
 * here as `typed`, or `schedule` (a schedule whose current prompt a person wrote).
 *
 * Every site that sends a prompt or a command to a session records here, before the send: the
 * machine's echo can then never get ahead of the record. The wait is bounded (`RECORD_WAIT_MS`).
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
	| { origin: "command" }
	| { origin: "schedule" }
	| { origin: "schedule-model"; writer: "chat" | "agent" }
	| { origin: "chat"; conversationId?: ObjectId; chatMessageId?: string };

export interface RecordedOrigin {
	origin: PromptOrigin;
	writer?: "chat" | "agent";
	conversationId?: ObjectId;
	chatMessageId?: string;
}

/** A fresh id for a prompt whose caller supplied none. */
export function mintMessageId(): string {
	return randomUUID();
}

/** How long a send waits for its record: a slow database must not hold up the user's prompt. */
export const RECORD_WAIT_MS = 1000;

/**
 * Records one prompt's origin. Best effort: a record that cannot be written, or not in
 * `waitMs`, leaves that message out of the reviewer's view of the user's words (the safe side),
 * and never stops or delays the send for long. The write goes on after a timeout.
 */
export async function recordPromptOrigin(
	where: { userId: ObjectId; deviceId: string; sessionId: string },
	clientMessageId: string,
	source: PromptSource,
	waitMs: number = RECORD_WAIT_MS
): Promise<void> {
	const set: Record<string, unknown> = { origin: source.origin, at: new Date() };
	const unset: Record<string, ""> = {};
	if (source.origin === "schedule-model") set.writer = source.writer;
	else unset.writer = "";
	if (source.origin === "chat" && source.conversationId) set.conversationId = source.conversationId;
	else unset.conversationId = "";
	if (source.origin === "chat" && source.chatMessageId) set.chatMessageId = source.chatMessageId;
	else unset.chatMessageId = "";
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		// A re-sent id replaces what was there; `$unset` is never empty here.
		const write = Promise.resolve(
			collections.codeMessageOrigins.updateOne(
				{ ...where, clientMessageId },
				{ $set: set, $unset: unset },
				{ upsert: true }
			)
		);
		const timedOut = new Promise<"timeout">((resolve) => {
			timer = setTimeout(() => resolve("timeout"), Math.max(0, waitMs));
		});
		const done = await Promise.race([write.then(() => "done" as const), timedOut]);
		if (done === "timeout") {
			write.catch(() => undefined);
			logger.warn(
				{ waitMs },
				"code: a prompt's origin was not recorded in time; the prompt is sent, and not counted as the user's"
			);
		}
	} catch (err) {
		logger.warn({ err: String(err) }, "code: could not record a prompt's origin");
	} finally {
		if (timer) clearTimeout(timer);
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
			...(r.chatMessageId ? { chatMessageId: r.chatMessageId } : {}),
		});
	}
	return out;
}

/** The newest chat that sent this session a prompt, from the origin records, with its message. */
export async function lastChatOf(
	userId: ObjectId,
	deviceId: string,
	sessionId: string
): Promise<{ conversationId: ObjectId; chatMessageId?: string } | null> {
	const row = await collections.codeMessageOrigins
		.find({ userId, deviceId, sessionId, origin: "chat", conversationId: { $exists: true } })
		.sort({ at: -1 })
		.limit(1)
		.next();
	if (!row?.conversationId) return null;
	return {
		conversationId: row.conversationId,
		...(row.chatMessageId ? { chatMessageId: row.chatMessageId } : {}),
	};
}

/**
 * A native fork starts from the source session's messages, with the ids they had: the fork gets
 * copies of the source's records, so the typed messages it inherited keep their provenance. Best
 * effort, like `recordPromptOrigin`; a record already there is kept.
 */
export async function copySessionOrigins(
	userId: ObjectId,
	deviceId: string,
	fromSessionId: string,
	toSessionId: string
): Promise<number> {
	try {
		const rows = await collections.codeMessageOrigins
			.find({ userId, deviceId, sessionId: fromSessionId })
			.toArray();
		if (rows.length === 0) return 0;
		await collections.codeMessageOrigins.bulkWrite(
			rows.map(({ _id: _omit, sessionId: _from, ...row }) => ({
				updateOne: {
					filter: {
						userId,
						deviceId,
						sessionId: toSessionId,
						clientMessageId: row.clientMessageId,
					},
					update: { $setOnInsert: { ...row, sessionId: toSessionId } },
					upsert: true,
				},
			})),
			{ ordered: false }
		);
		return rows.length;
	} catch (err) {
		logger.warn({ err: String(err) }, "code: could not copy a forked session's prompt origins");
		return 0;
	}
}

/** The session is gone: so are its origin records. */
export async function deleteSessionOrigins(
	userId: ObjectId,
	deviceId: string,
	sessionId: string
): Promise<void> {
	await collections.codeMessageOrigins.deleteMany({ userId, deviceId, sessionId });
}
