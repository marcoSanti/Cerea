/**
 * The desktop app pairs its own galopin without a second approval (ADR 0138; desktop-app.md,
 * "Pairing at first sign-in").
 *
 * A machine that connects with a valid bearer only reaches `pending`; a person confirms it in
 * the browser, because a device-code phish would otherwise hand an attacker's computer to the
 * victim's account. The desktop app's own galopin does not need that second look: the app is
 * signed in in its own window, and asks Cerea, over that session, to expect one named machine.
 *
 * The expectation is a one-time record for (this user, this machine id). It is bound to the
 * signed-in session (the user comes from the session, never from the request body), lives ten
 * minutes, and is consumed by the first connection of that machine under that same user, which
 * then arrives already `paired`. A machine id the app did not name (an attacker's galopin
 * enrolled with the victim's account) never matches, so it stays `pending` for the usual
 * confirmation. Connectors machines only: coding agents stay a separate, explicit Confirm.
 */
import type { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";

export const APP_PAIRING_TTL_MS = 10 * 60_000;

export interface CodeAppPairing {
	_id: ObjectId;
	userId: ObjectId;
	machineId: string;
	createdAt: Date;
	expiresAt: Date;
}

/** galopin's machine ids are UUIDs; anything else is not one the app could have read from its own file. */
export const validMachineId = (v: unknown): v is string =>
	typeof v === "string" && /^[0-9a-zA-Z-]{8,64}$/.test(v);

/** Records that `userId`'s desktop app expects this machine. Asking again renews the same record. */
export async function mintAppPairing(
	userId: ObjectId,
	machineId: string,
	now: Date = new Date()
): Promise<Date> {
	const expiresAt = new Date(now.getTime() + APP_PAIRING_TTL_MS);
	await collections.codeAppPairings.updateOne(
		{ userId, machineId },
		{ $set: { createdAt: now, expiresAt } },
		{ upsert: true }
	);
	return expiresAt;
}

/** Uses the expectation up: true once for a live record of this user and machine, false otherwise. */
export async function consumeAppPairing(
	userId: ObjectId,
	machineId: string,
	now: Date = new Date()
): Promise<boolean> {
	const taken = await collections.codeAppPairings.findOneAndDelete(
		{ userId, machineId, expiresAt: { $gt: now } },
		{ includeResultMetadata: false }
	);
	return !!taken;
}
