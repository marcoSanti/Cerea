/**
 * The commands a user allowed on a session's cards (ADR 0156), stored in `codeApprovals` for the
 * reviewer of that session. Written only for a user's own answer (`code/panel/approvals.ts`).
 * Deleted with the session, merged and erased with the account, expired after 90 days. Not copied
 * to a fork.
 */
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { ownerFilterValue, ownerToStore } from "#lib/server/identity/personKey.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";

/** How long the user's answer waits for its record. */
export const APPROVAL_WAIT_MS = 500;
/** The most records one review reads. */
const READ_LIMIT = 1000;

/** Best effort: never fails, and returns after `waitMs` at the latest. */
export async function recordApproval(
	{
		userId,
		...where
	}: { userId: OwnerKey; deviceId: string; sessionId: string; requestId: string },
	command: string,
	decision: "once" | "always",
	waitMs: number = APPROVAL_WAIT_MS
): Promise<void> {
	const write = (async () => {
		await collections.codeApprovals.updateOne(
			{ userId: await ownerToStore(userId), ...where },
			{ $set: { command, decision, at: new Date() } },
			{ upsert: true }
		);
	})().catch((err) => logger.warn({ err: String(err) }, "code: could not record an approval"));
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([write, new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
	clearTimeout(timer);
}

/** The records of these sessions of one computer, newest first. */
export async function sessionApprovals(userId: OwnerKey, deviceId: string, sessionIds: string[]) {
	return collections.codeApprovals
		.find(
			{ userId: await ownerFilterValue(userId), deviceId, sessionId: { $in: sessionIds } },
			{ projection: { _id: 0, command: 1, decision: 1, at: 1 } }
		)
		.sort({ at: -1 })
		.limit(READ_LIMIT)
		.toArray();
}

export async function deleteSessionApprovals(
	userId: OwnerKey,
	deviceId: string,
	sessionId: string
): Promise<void> {
	await collections.codeApprovals.deleteMany({
		userId: await ownerFilterValue(userId),
		deviceId,
		sessionId,
	});
}
