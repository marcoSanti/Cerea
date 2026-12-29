import { ObjectId } from "mongodb";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";
import { collections } from "#lib/server/database.ts";
import { ownerFilterValue } from "#lib/server/identity/personKey.ts";
import { logger } from "#lib/server/logger.ts";
import { deleteDeviceScopes } from "./fileRegistry";
import { revokeDeviceTickets } from "./tickets";

/**
 * A machine was unpaired or removed (ADR 0152): its transfer tickets stop working now, and the
 * files kept for its sessions (with their blobs) and their links to chats are deleted. Runs behind the response, so a failure
 * is logged, never surfaced; the daily agent-session sweep deletes the files of any machine whose
 * row is gone or revoked, so a failure here (or a revoked machine, which only loses its tickets
 * at once) is collected there. `sweepRemovedDeviceLinks` does the same for the links.
 */
export async function onDeviceRemoved(userId: OwnerKey, deviceId: string): Promise<void> {
	await revokeDeviceTickets(deviceId).catch((err) =>
		logger.error({ err, deviceId }, "failed to revoke a removed device's transfer tickets")
	);
	await deleteDeviceScopes(userId, deviceId).catch((err) =>
		logger.error({ err, deviceId }, "failed to delete a removed device's kept files")
	);
	await deleteDeviceLinks(userId, deviceId).catch((err) =>
		logger.error({ err, deviceId }, "failed to delete a removed device's session links")
	);
}

/** The machine never comes back under this id (its row is a tombstone), so neither do its sessions. */
async function deleteDeviceLinks(userId: OwnerKey, deviceId: string): Promise<void> {
	await collections.agentSessionChats.deleteMany({
		userId: await ownerFilterValue(userId),
		deviceId,
	});
}

/**
 * The daily pass over the links of removed machines: those from before removal deleted them, and one
 * written while its machine was being removed. A machine the gateway revoked is still in the user's
 * list (`revokedAt`), so its links stay until the user removes it. By the machine alone, whose id is
 * unique: on an account merge its row and its links may be under different owners.
 * Returns how many links were deleted.
 */
export async function sweepRemovedDeviceLinks(): Promise<number> {
	const linked = await collections.agentSessionChats
		.aggregate<{ _id: string }>([{ $group: { _id: "$deviceId" } }])
		.toArray();
	const ids = linked.map((row) => row._id);
	if (!ids.length) return 0;
	const kept = await collections.codeDevices
		.find({
			_id: { $in: ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id)) },
			$or: [{ status: { $ne: "revoked" } }, { revokedAt: { $exists: true } }],
		})
		.project<{ _id: ObjectId }>({ _id: 1 })
		.toArray();
	const there = new Set(kept.map((device) => device._id.toHexString()));
	const removed = ids.filter((id) => !there.has(id));
	if (!removed.length) return 0;
	const { deletedCount } = await collections.agentSessionChats.deleteMany({
		deviceId: { $in: removed },
	});
	return deletedCount;
}
