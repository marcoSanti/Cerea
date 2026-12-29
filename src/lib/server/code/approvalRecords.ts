/**
 * What a user allowed on a session's cards (ADR 0156), stored in `codeApprovals` for the reviewer
 * of that session: a fingerprint of the command and its versions, never the command. Written only
 * for a user's own answer (`code/panel/approvals.ts`). Deleted with the session or its root, merged
 * and erased with the account, expired after 90 days. Not copied to a fork.
 */
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { ownerFilterValue, ownerToStore } from "#lib/server/identity/personKey.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";
import type { CommandPrint } from "#lib/server/review/approvals.ts";

/** How long the user's answer waits for its record. */
export const APPROVAL_WAIT_MS = 500;
/** The most records one review reads. */
const READ_LIMIT = 1000;

/** Writes under way, so that one which lands after its session was deleted is undone. */
const writing = new Set<{
	deviceId: string;
	sessionId: string;
	rootId: string;
	deleted: boolean;
}>();

/** Best effort: never fails, and returns after `waitMs` at the latest. */
export async function recordApproval(
	{
		userId,
		rootId,
		...where
	}: { userId: OwnerKey; deviceId: string; sessionId: string; rootId: string; requestId: string },
	print: CommandPrint,
	decision: "once" | "always",
	waitMs: number = APPROVAL_WAIT_MS
): Promise<void> {
	const entry = { deviceId: where.deviceId, sessionId: where.sessionId, rootId, deleted: false };
	writing.add(entry);
	const write = (async () => {
		const row = { userId: await ownerToStore(userId), ...where };
		await collections.codeApprovals.updateOne(
			row,
			{ $set: { rootId, ...print, decision, at: new Date() } },
			{ upsert: true }
		);
		if (entry.deleted) await collections.codeApprovals.deleteOne(row);
	})()
		.catch((err) => logger.warn({ err: String(err) }, "code: could not record an approval"))
		.finally(() => writing.delete(entry));
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([write, new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
	clearTimeout(timer);
}

/** The records of these sessions of one computer, newest first. */
export async function sessionApprovals(userId: OwnerKey, deviceId: string, sessionIds: string[]) {
	return collections.codeApprovals
		.find(
			{ userId: await ownerFilterValue(userId), deviceId, sessionId: { $in: sessionIds } },
			{ projection: { _id: 0, exact: 1, shape: 1, versions: 1, decision: 1, at: 1 } }
		)
		.sort({ at: -1 })
		.limit(READ_LIMIT)
		.toArray();
}

/** The session's records, and those of the sub-agents under it. */
export async function deleteSessionApprovals(
	userId: OwnerKey,
	deviceId: string,
	sessionId: string
): Promise<void> {
	for (const w of writing) {
		if (w.deviceId === deviceId && (w.sessionId === sessionId || w.rootId === sessionId)) {
			w.deleted = true;
		}
	}
	await collections.codeApprovals.deleteMany({
		userId: await ownerFilterValue(userId),
		deviceId,
		$or: [{ sessionId }, { rootId: sessionId }],
	});
}
