/**
 * The desktop app asks Cerea to expect its own galopin (ADR 0138; appPairing.ts).
 *
 * Called by the app from its signed-in window, after galopin enrolled and before it connects.
 * A connectors machine now pairs itself at its first hello (machines.ts `onHello`), so this record
 * no longer decides whether it is paired; the hello only uses it up. What stays is the answer the
 * app waits for, and the promotion of a row that was waiting from before that change. The user is
 * the session's, the machine id is the one the app read from its own galopin directory, and the
 * record is single use and expires.
 *
 * A server that has local connectors off answers 404 and one whose sign-in is older than 7 days
 * answers 401 `reauth_required`, so the app can say so plainly instead of waiting for a machine
 * that will not be let in.
 */
import { error, json, type RequestHandler } from "@sveltejs/kit";
import { collections } from "#lib/server/database.ts";
import { requireLocalConnectors } from "#lib/server/localConnectors.ts";
import { notifyDevicePaired } from "#lib/server/code/machines.ts";
import { sessionAuthFresh } from "#lib/server/code/stepUp.ts";
import { mintAppPairing, validMachineId } from "#lib/server/code/appPairing.ts";
import { machineMode } from "#lib/types/machineProtocol.ts";

export const POST: RequestHandler = async ({ locals, request }) => {
	const { userId } = requireLocalConnectors(locals);
	const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
	if (type !== "application/json") error(400, "Expected Content-Type: application/json.");
	const body = (await request.json().catch(() => null)) as { machineId?: unknown } | null;
	if (!body || !validMachineId(body.machineId)) error(400, "Expected { machineId }.");
	if (!locals.sessionId || !(await sessionAuthFresh(locals.sessionId))) {
		return json(
			{ code: "reauth_required", message: "Your sign-in is older than 7 days. Sign in again." },
			{ status: 401, headers: { "Cache-Control": "no-store" } }
		);
	}
	const machineId = body.machineId;

	const existing = await collections.codeDevices.findOne({ userId, machineId });
	if (existing?.status === "revoked") {
		error(409, "This computer was removed. Remove it from the server's list to pair it again.");
	}
	if (existing) {
		// It connected first: the same one-time approval, applied to the row that is waiting.
		if (existing.status === "pending" && machineMode(existing.machine) === "connectors") {
			const now = new Date();
			await collections.codeDevices.updateOne(
				{ _id: existing._id, status: "pending" },
				{ $set: { status: "paired", pairedAt: now, updatedAt: now } }
			);
			notifyDevicePaired(existing._id.toString());
		}
		return json({ paired: true }, { headers: { "Cache-Control": "no-store" } });
	}
	const expiresAt = await mintAppPairing(userId, machineId);
	return json({ paired: false, expiresAt }, { headers: { "Cache-Control": "no-store" } });
};
