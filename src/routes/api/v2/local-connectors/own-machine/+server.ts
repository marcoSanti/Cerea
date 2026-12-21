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
 * A server that has local connectors off answers 404. A sign-in older than 7 days answers 401
 * `reauth_required` only where this call would promote a row that was waiting (that is an approval,
 * so it asks the same freshness as the Approve click); minting the record decides nothing and needs
 * no fresh sign-in, so the app is never left without an answer.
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
	const machineId = body.machineId;

	const existing = await collections.codeDevices.findOne({ userId, machineId });
	if (existing?.status === "revoked") {
		error(409, "This computer was removed. Remove it from the server's list to pair it again.");
	}
	if (existing) {
		// It connected first. A row still waiting from before connectors machines paired themselves
		// is approved here, as the Approve click would: that needs the same fresh sign-in.
		if (existing.status === "pending" && machineMode(existing.machine) === "connectors") {
			if (!locals.sessionId || !(await sessionAuthFresh(locals.sessionId))) {
				return json(
					{ code: "reauth_required", message: "Your sign-in is older than 7 days. Sign in again." },
					{ status: 401, headers: { "Cache-Control": "no-store" } }
				);
			}
			const now = new Date();
			const promoted = await collections.codeDevices.updateOne(
				{ _id: existing._id, status: "pending", "machine.mode": "connectors" },
				{ $set: { status: "paired", pairedAt: now, pairedVia: "approve", updatedAt: now } }
			);
			if (promoted.modifiedCount === 1) notifyDevicePaired(existing._id.toString(), "connectors");
		} else if (
			existing.status === "paired" &&
			existing.pairedVia === "hello" &&
			machineMode(existing.machine) === "connectors"
		) {
			// It paired itself at its first hello before the app's ask arrived. The app, signed in
			// as this user and naming this computer's own machine id, vouches for it exactly as a
			// record minted in time would have: its shared folders and browser start on.
			await collections.codeDevices.updateOne(
				{ _id: existing._id, status: "paired", pairedVia: "hello", "machine.mode": "connectors" },
				{ $set: { pairedVia: "app", updatedAt: new Date() } }
			);
		}
		return json({ paired: true }, { headers: { "Cache-Control": "no-store" } });
	}
	const expiresAt = await mintAppPairing(userId, machineId);
	return json({ paired: false, expiresAt }, { headers: { "Cache-Control": "no-store" } });
};
