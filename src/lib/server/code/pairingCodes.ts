/**
 * Pairing codes: the proof that the user's own signed-in Cerea started a pairing, so that a
 * coding-agent computer presenting one in its hello is paired with no Confirm (`onHello`;
 * agent/PROTOCOL.md §4). The command under "Pair a computer" carries one to galopin
 * (`GALOPIN_PAIR_CODE`).
 *
 * A code is 256 random bits, kept only as its hash, bound to the user it was minted for, valid for
 * fifteen minutes and used up by the first hello that presents it as that user. Never log one.
 */
import type { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { hashSecret, randomSecret } from "#lib/server/appSignIn/secrets.ts";
import { ownerFilterValue, writeOwnerKey } from "#lib/server/identity/personKey.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";

export const PAIRING_CODE_PREFIX = "cerea_pc_";
export const PAIRING_CODE_TTL_MS = 15 * 60_000;

export interface CodePairingCode {
	/** The code's SHA-256, hex. */
	_id: string;
	userId: OwnerKey;
	createdAt: Date;
	expiresAt: Date;
}

const CODE_FORMAT = /^cerea_pc_[\w-]{43}$/;

export async function mintPairingCode(
	userId: ObjectId,
	now: Date = new Date()
): Promise<{ code: string; expiresAt: Date }> {
	const code = `${PAIRING_CODE_PREFIX}${randomSecret()}`;
	const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS);
	await collections.codePairingCodes.insertOne({
		_id: hashSecret(code),
		userId: await writeOwnerKey(userId),
		createdAt: now,
		expiresAt,
	});
	return { code, expiresAt };
}

/**
 * Uses the code up: true once for a live code of this user, false otherwise. Another user's code is
 * left as it is. One database operation, so of two presentations at once only one gets true.
 */
export async function consumePairingCode(
	userId: ObjectId,
	code: string,
	now: Date = new Date()
): Promise<boolean> {
	if (!CODE_FORMAT.test(code)) return false;
	const taken = await collections.codePairingCodes.findOneAndDelete(
		{ _id: hashSecret(code), userId: await ownerFilterValue(userId), expiresAt: { $gt: now } },
		{ includeResultMetadata: false }
	);
	return !!taken;
}
