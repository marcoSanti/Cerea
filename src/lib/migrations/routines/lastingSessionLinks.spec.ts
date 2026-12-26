import { ObjectId } from "mongodb";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { forcePersonKeyStateForTests } from "#lib/server/identity/personKey.ts";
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

	it("does not write again what was deleted after it was last started", async () => {
		await device();
		await chat([{ sessionId: "deleted" }, { sessionId: "again" }, { sessionId: "failed" }]);
		const audit = (sessionId: string, action: string, outcome: string, minute: number) =>
			collections.codeAudit.insertOne({
				_id: new ObjectId(),
				userId,
				deviceId: new ObjectId(deviceId),
				sessionId,
				action,
				outcome,
				at: new Date(updatedAt.getTime() + minute * 60_000),
			} as never);
		const carded = (await collections.conversations.findOne({ userId }))?._id.toString();
		for (const sessionId of ["deleted", "again", "failed"]) {
			await audit(sessionId, "agent.start", "ok", 0);
			await collections.codeAudit.updateOne(
				{ userId, sessionId, action: "agent.start" },
				{ $set: { conversationId: carded } }
			);
		}
		await audit("deleted", "agent.delete", "already-gone", 1);
		await audit("again", "agent.delete", "ok", 1);
		await audit("again", "agent.start", "ok", 2);
		await collections.codeAudit.updateOne(
			{ userId, sessionId: "again", at: new Date(updatedAt.getTime() + 120_000) },
			{ $set: { conversationId: carded } }
		);
		await audit("failed", "agent.delete", "failed", 1);

		await lastingSessionLinks(collections);

		expect(await read("deleted")).toBeNull();
		expect(await read("again")).not.toBeNull();
		expect(await read("failed")).not.toBeNull();
	});

	it("finds the computer of a chat kept under the person key", async () => {
		await device();
		const gatewayUserId = `gw-${new ObjectId()}`;
		await collections.users.insertOne({ _id: userId, gatewayUserId } as never);
		forcePersonKeyStateForTests("done");
		const mine = await chat([{ sessionId: "expired" }]);
		await collections.conversations.updateOne({ _id: mine }, { $set: { userId: gatewayUserId } });
		try {
			await lastingSessionLinks(collections);
			expect(await collections.agentSessionChats.findOne({ userId: gatewayUserId })).toMatchObject({
				sessionId: "expired",
				startedIn: mine,
			});
		} finally {
			forcePersonKeyStateForTests(undefined);
			await collections.agentSessionChats.deleteMany({ userId: gatewayUserId });
			await collections.conversations.deleteMany({ userId: gatewayUserId });
			await collections.users.deleteMany({ _id: userId });
		}
	});
});
