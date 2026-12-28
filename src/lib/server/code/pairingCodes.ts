/**
 * Pairing codes: the proof that the user's own signed-in Cerea started a pairing, so that a
 * coding-agent computer presenting one in its hello is paired with no Confirm (`onHello`;
 * agent/PROTOCOL.md §4). The command under "Pair a computer" carries one to galopin
 * (`GALOPIN_PAIR_CODE`).
 *
 * A code is 256 random bits, kept only as its hash, bound to the user it was minted for and to the
 * sign-in that asked for it, valid for fifteen minutes and used up by the first hello that presents
 * it as that user. It pairs nothing once that sign-in has ended, and removing (or rejecting) a
 * computer drops all of the user's unused codes. Never log one.
 */
import { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { signInActive } from "#lib/server/appSignIn/active.ts";
import { APP_SESSION_PREFIX, isAppSessionId } from "#lib/server/appSignIn/sessionId.ts";
import { hashSecret, randomSecret } from "#lib/server/appSignIn/secrets.ts";
import { ownerFilterValue, writeOwnerKey } from "#lib/server/identity/personKey.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";

export const PAIRING_CODE_PREFIX = "cerea_pc_";
export const PAIRING_CODE_TTL_MS = 15 * 60_000;
/** A user's live codes beyond the newest this many are dropped at mint. */
export const PAIRING_CODES_PER_USER = 10;

export interface CodePairingCode {
	/** The code's SHA-256, hex. */
	_id: string;
	userId: OwnerKey;
	/**
	 * The sign-in that asked for it, as `locals.sessionId` names it: the hash a web session's row is
	 * stored under (never the cookie's value), or an app sign-in's `app:` id.
	 */
	sessionId: string;
	createdAt: Date;
	expiresAt: Date;
}

const CODE_FORMAT = /^cerea_pc_[\w-]{43}$/;

export async function mintPairingCode(
	userId: ObjectId,
	sessionId: string,
	now: Date = new Date()
): Promise<{ code: string; expiresAt: Date }> {
	// A code with no sign-in to end with is never made.
	if (!sessionId) throw new Error("A pairing code needs the sign-in that asks for it.");
	const code = `${PAIRING_CODE_PREFIX}${randomSecret()}`;
	const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS);
	await collections.codePairingCodes.insertOne({
		_id: hashSecret(code),
		userId: await writeOwnerKey(userId),
		sessionId,
		createdAt: now,
		expiresAt,
	});
	// After the insert, so that codes minted at the same moment are counted too.
	const surplus = await collections.codePairingCodes
		.find(
			{ userId: await ownerFilterValue(userId), expiresAt: { $gt: now } },
			{ projection: { _id: 1 } }
		)
		.sort({ createdAt: -1, _id: -1 })
		.skip(PAIRING_CODES_PER_USER)
		.toArray();
	if (surplus.length > 0) {
		await collections.codePairingCodes.deleteMany({ _id: { $in: surplus.map((row) => row._id) } });
	}
	return { code, expiresAt };
}

/** Whether the sign-in that minted a code still exists and is in use (as stepUp.ts looks it up). */
async function signInStands(sessionId: string | undefined, now: Date): Promise<boolean> {
	if (!sessionId) return false;
	if (isAppSessionId(sessionId)) {
		const id = sessionId.slice(APP_SESSION_PREFIX.length);
		if (!ObjectId.isValid(id)) return false;
		return !!(await collections.appSignIns.countDocuments(
			{ _id: new ObjectId(id), ...signInActive(now) },
			{ limit: 1 }
		));
	}
	return !!(await collections.sessions.countDocuments(
		{ sessionId, expiresAt: { $gt: now } },
		{ limit: 1 }
	));
}

/**
 * Uses the code up. Non-null once for a live code of this user whose sign-in still stands, naming
 * the app sign-in that asked for it (nothing for the web's); null otherwise. Another user's code is
 * left as it is. The code is taken in one database operation, so of two presentations at once only
 * one can succeed; the sign-in is checked after.
 */
export async function consumePairingCode(
	userId: ObjectId,
	code: string,
	now: Date = new Date()
): Promise<{ appSignInId?: string } | null> {
	if (!CODE_FORMAT.test(code)) return null;
	const taken = await collections.codePairingCodes.findOneAndDelete(
		{ _id: hashSecret(code), userId: await ownerFilterValue(userId), expiresAt: { $gt: now } },
		{ includeResultMetadata: false }
	);
	if (!taken || !(await signInStands(taken.sessionId, now))) return null;
	return isAppSessionId(taken.sessionId)
		? { appSignInId: taken.sessionId.slice(APP_SESSION_PREFIX.length) }
		: {};
}

/** Drops all of the user's unused codes: after one of their computers is removed or rejected. */
export async function dropPairingCodes(userId: ObjectId): Promise<void> {
	await collections.codePairingCodes.deleteMany({ userId: await ownerFilterValue(userId) });
}

/** Drops a web session's unused codes: its sign-in was refused while its row stays. */
export async function dropPairingCodesOfSignIn(sessionId: string): Promise<void> {
	await collections.codePairingCodes.deleteMany({ sessionId });
}

/**
 * Signing in again in the same browser replaces the session row. The user's codes follow, so that a
 * command already copied keeps working. Only for the same user's codes.
 */
export async function carryPairingCodes(userId: ObjectId, from: string, to: string): Promise<void> {
	await collections.codePairingCodes.updateMany(
		{ userId: await ownerFilterValue(userId), sessionId: from },
		{ $set: { sessionId: to } }
	);
}
