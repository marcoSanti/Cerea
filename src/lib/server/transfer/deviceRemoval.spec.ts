/** A removed computer's links between its sessions and chats: real Mongo. */
import { ObjectId } from "mongodb";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { onDeviceRemoved, sweepRemovedDeviceLinks } from "./deviceRemoval";

const userId = new ObjectId();
const now = new Date();

async function link(deviceId: string, owner = userId) {
	await collections.agentSessionChats.insertOne({
		_id: new ObjectId(),
		userId: owner,
		deviceId,
		sessionId: "s1",
		conversationId: new ObjectId(),
		startedIn: new ObjectId(),
		title: "Backup",
		machine: "nas",
		workspaceId: "w1",
		workspace: "repo",
		createdAt: now,
		updatedAt: now,
	});
}

/** A computer with a link; `row` is what its record says, or null for none. */
async function computer(row: Record<string, unknown> | null): Promise<string> {
	const _id = new ObjectId();
	if (row) {
		await collections.codeDevices.insertOne({
			_id,
			userId,
			machineId: _id.toHexString(),
			name: "nas",
			createdAt: now,
			updatedAt: now,
			...row,
		} as never);
	}
	await link(_id.toHexString());
	return _id.toHexString();
}

const linked = async () =>
	(await collections.agentSessionChats.find({}).toArray()).map((row) => row.deviceId).sort();

const clear = async () => {
	await collections.agentSessionChats.deleteMany({});
	await collections.codeDevices.deleteMany({});
};

beforeAll(async () => {
	await ready;
	await clear();
});
afterEach(clear);

describe("links of a removed computer", () => {
	it("go with the computer, and only its own", async () => {
		const removed = await computer({ status: "revoked" });
		const other = await computer({ status: "paired" });
		await onDeviceRemoved(userId, removed);
		expect(await linked()).toEqual([other]);
	});

	it("are swept when the computer was removed before, or has no record", async () => {
		await computer({ status: "revoked" });
		await computer(null);
		// Offline or not is not in the record. One the gateway revoked is still in the user's list.
		const kept = [
			await computer({ status: "paired" }),
			await computer({ status: "pending" }),
			await computer({ status: "revoked", revokedAt: now }),
		].sort();
		expect(await sweepRemovedDeviceLinks()).toBe(2);
		expect(await linked()).toEqual(kept);
		expect(await sweepRemovedDeviceLinks()).toBe(0);
	});

	it("are judged by the computer, not by whose account its record is under", async () => {
		const deviceId = await computer({ status: "paired", userId: new ObjectId() });
		expect(await sweepRemovedDeviceLinks()).toBe(0);
		expect(await linked()).toEqual([deviceId]);
	});
});
