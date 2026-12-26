import { ObjectId } from "mongodb";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { lastingSessionLinks } from "./lastingSessionLinks";

const userId = new ObjectId();
const deviceId = new ObjectId().toHexString();
const updatedAt = new Date("2026-12-01T00:00:00Z");
const THIRTY_DAYS = 30 * 86_400_000;

beforeAll(async () => {
	await ready;
});
afterEach(async () => {
	await collections.agentSessionChats.deleteMany({ userId });
	await collections.conversations.deleteMany({ userId });
	await collections.codeDevices.deleteMany({ userId });
	await collections.codeAudit.deleteMany({ userId });
});

async function row(sessionId: string, over: Record<string, unknown> = {}) {
	await collections.agentSessionChats.insertOne({
		_id: new ObjectId(),
		userId,
		deviceId,
		sessionId,
		conversationId: new ObjectId(),
		title: "t",
		machine: "m",
		workspaceId: "w",
		workspace: "repo",
		createdAt: updatedAt,
		updatedAt,
		...over,
	});
}
const read = (sessionId: string) => collections.agentSessionChats.findOne({ userId, sessionId });

async function chat(cards: Array<{ sessionId: string; action?: string }> = []) {
	const _id = new ObjectId();
	await collections.conversations.insertOne({
		_id,
		userId,
		title: "c",
		model: "m",
		messages: [
			{
				id: "a",
				from: "assistant",
				content: "",
				createdAt: updatedAt,
				updates: cards.map(({ sessionId, action = "started" }) => ({
					type: MessageUpdateType.AgentSession,
					action,
					deviceId,
					sessionId,
					workspaceId: "w",
					title: "Carded",
					labels: { device: "Laptop", workspace: "repo" },
				})),
			},
		],
		createdAt: updatedAt,
		updatedAt,
	} as never);
	return _id;
}

const device = () =>
	collections.codeDevices.insertOne({
		_id: new ObjectId(deviceId),
		userId,
		status: "paired",
		name: "Laptop",
		createdAt: updatedAt,
		updatedAt,
	} as never);

describe("lasting session links", () => {
	it("expires only the rows without an owner, a chat that is gone owning nothing", async () => {
		const mine = await chat();
		await row("owned", { startedIn: mine, expiresAt: new Date() });
		await row("gone", { startedIn: new ObjectId() });
		await row("prompted", { startedIn: null });
		await row("kept", { startedIn: null, detached: true });

		await lastingSessionLinks(collections);

		expect(await read("owned")).not.toHaveProperty("expiresAt");
		expect((await read("owned"))?.startedIn).toEqual(mine);
		const expiry = new Date(updatedAt.getTime() + THIRTY_DAYS);
		expect(await read("gone")).toMatchObject({ startedIn: null, expiresAt: expiry });
		expect((await read("prompted"))?.expiresAt).toEqual(expiry);
		expect(await read("kept")).not.toHaveProperty("expiresAt");
	});

	it("writes the expired rows again from the chat's started cards", async () => {
		await device();
		const mine = await chat([
			{ sessionId: "expired" },
			{ sessionId: "deleted" },
			{ sessionId: "deleted", action: "deleted" },
			{ sessionId: "messaged", action: "prompted" },
			{ sessionId: "taken" },
			{ sessionId: "kept" },
		]);
		// Someone else has the id now, and one the user kept as its own.
		await row("taken", { startedIn: null });
		await row("kept", { startedIn: null, detached: true });

		await lastingSessionLinks(collections);
		await lastingSessionLinks(collections);

		expect(await read("expired")).toMatchObject({
			startedIn: mine,
			conversationId: mine,
			title: "Carded",
			machine: "Laptop",
			stopped: true,
		});
		expect(await read("expired")).not.toHaveProperty("expiresAt");
		expect(await read("deleted")).toBeNull();
		expect(await read("messaged")).toBeNull();
		expect((await read("taken"))?.startedIn).toBeNull();
		expect((await read("kept"))?.detached).toBe(true);
		expect(await collections.agentSessionChats.countDocuments({ userId })).toBe(3);
	});

	it("leaves the rows to the TTL on expiresAt, the one on updatedAt dropped", async () => {
		await expect
			.poll(async () => {
				const indexes = await collections.agentSessionChats.indexes();
				return indexes
					.filter((index) => index.expireAfterSeconds !== undefined)
					.map((index) => [Object.keys(index.key).join(), index.expireAfterSeconds]);
			})
			.toEqual([["expiresAt", 0]]);
	});
});
