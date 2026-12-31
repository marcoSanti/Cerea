/** "Never use the approval model" (ADR 0107): the owner's flag, on the owner's device only. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const owner = new ObjectId();
vi.mock("#lib/server/codeDevices.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/server/codeDevices.ts")>()),
	requireCodeAgents: vi.fn(async () => {}),
}));
vi.mock("#lib/server/code/machines.ts", () => ({
	dropMachineConnection: vi.fn(),
	notifyDevicePaired: vi.fn(),
	isMachineOnline: () => false,
}));

const resent = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("#lib/server/review/resend.ts", () => ({ resendAutoMapToDevice: resent }));

import { collections, ready } from "#lib/server/database.ts";
import { deviceOptedOut } from "#lib/server/agentReview.ts";
import { PATCH } from "./+server";

beforeAll(async () => {
	await ready;
});
afterEach(async () => {
	await collections.codeDevices.deleteMany({ userId: owner });
});

const patch = (userId: ObjectId, id: string, body: unknown) =>
	PATCH({
		locals: { user: { _id: userId } },
		url: new URL(`http://localhost/api/v2/code/devices?id=${id}`),
		request: new Request("http://localhost/x", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
	} as never);

describe("never-review", () => {
	it("sets and clears the flag for the owner, and the review service reads it", async () => {
		const _id = new ObjectId();
		await collections.codeDevices.insertOne({
			_id,
			userId: owner,
			machineId: `m-${_id}`,
			status: "paired",
			name: "m",
		} as never);
		expect(
			(await patch(owner, _id.toString(), { action: "never-review", value: true })).status
		).toBe(200);
		expect(await deviceOptedOut(owner, _id.toString())).toBe(true);
		// Its sessions on Auto are given the map that goes with the switch, on each change.
		expect(resent).toHaveBeenLastCalledWith(owner, _id.toString());
		await patch(owner, _id.toString(), { action: "never-review", value: false });
		expect(await deviceOptedOut(owner, _id.toString())).toBe(false);
		expect(resent).toHaveBeenCalledTimes(2);
	});

	it("is a 404 on somebody else's device, and 400 without a boolean", async () => {
		const _id = new ObjectId();
		await collections.codeDevices.insertOne({
			_id,
			userId: owner,
			machineId: `m-${_id}`,
			status: "paired",
			name: "m",
		} as never);
		await expect(
			patch(new ObjectId(), _id.toString(), { action: "never-review", value: true })
		).rejects.toMatchObject({ status: 404 });
		await expect(
			patch(owner, _id.toString(), { action: "never-review", value: "yes" })
		).rejects.toMatchObject({ status: 400 });
		expect(await deviceOptedOut(owner, _id.toString())).toBe(false);
	});
});
