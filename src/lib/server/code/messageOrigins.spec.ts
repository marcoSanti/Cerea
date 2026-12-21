import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";
import { USER_KEYED_COLLECTIONS } from "#lib/server/identity/userKeyedCollections.ts";
import { deleteSessionOrigins, lastChatOf, originsOf, recordPromptOrigin } from "./messageOrigins";

let user: ObjectId;
const where = (sessionId = "s1", deviceId = "d1") => ({ userId: user, deviceId, sessionId });

beforeAll(async () => {
	await ready;
});
afterEach(async () => {
	await collections.codeMessageOrigins.deleteMany({ userId: user });
});

describe("prompt origins (ADR 0156)", () => {
	it("one row per user, computer, session and message id; a re-sent id replaces the row", async () => {
		user = new ObjectId();
		await recordPromptOrigin(where(), "m1", { origin: "typed" });
		await recordPromptOrigin(where(), "m1", { origin: "schedule-model", writer: "agent" });
		await recordPromptOrigin(where(), "m2", { origin: "typed" });
		expect(await collections.codeMessageOrigins.countDocuments({ userId: user })).toBe(2);
		const found = await originsOf(user, "d1", "s1", ["m1", "m2", "m3"]);
		expect(found.get("m1")).toEqual({ origin: "schedule-model", writer: "agent" });
		expect(found.get("m2")).toEqual({ origin: "typed" });
		expect(found.has("m3")).toBe(false);
	});

	it("a row of another user, computer or session is never found", async () => {
		user = new ObjectId();
		await recordPromptOrigin(where(), "m1", { origin: "typed" });
		expect((await originsOf(new ObjectId(), "d1", "s1", ["m1"])).size).toBe(0);
		expect((await originsOf(user, "d2", "s1", ["m1"])).size).toBe(0);
		expect((await originsOf(user, "d1", "s2", ["m1"])).size).toBe(0);
	});

	it("keeps the writer of a model's schedule prompt and the chat of a chat prompt, and no text", async () => {
		user = new ObjectId();
		const conversationId = new ObjectId();
		await recordPromptOrigin(where(), "m1", { origin: "chat", conversationId });
		await recordPromptOrigin(where(), "m2", { origin: "schedule-model", writer: "chat" });
		const rows = await collections.codeMessageOrigins.find({ userId: user }).toArray();
		expect(Object.keys(rows[0]).sort()).toEqual([
			"_id",
			"at",
			"clientMessageId",
			"conversationId",
			"deviceId",
			"origin",
			"sessionId",
			"userId",
		]);
		expect((await originsOf(user, "d1", "s1", ["m1"])).get("m1")?.conversationId).toEqual(
			conversationId
		);
		expect((await originsOf(user, "d1", "s1", ["m2"])).get("m2")?.writer).toBe("chat");
	});

	it("names the newest chat that prompted a session", async () => {
		user = new ObjectId();
		const first = new ObjectId();
		const second = new ObjectId();
		expect(await lastChatOf(user, "d1", "s1")).toBeNull();
		await recordPromptOrigin(where(), "m1", { origin: "chat", conversationId: first });
		await new Promise((r) => setTimeout(r, 5));
		await recordPromptOrigin(where(), "m2", { origin: "chat", conversationId: second });
		await recordPromptOrigin(where(), "m3", { origin: "typed" });
		expect(await lastChatOf(user, "d1", "s1")).toEqual(second);
	});

	it("go with the session", async () => {
		user = new ObjectId();
		await recordPromptOrigin(where("s1"), "m1", { origin: "typed" });
		await recordPromptOrigin(where("s2"), "m1", { origin: "typed" });
		await deleteSessionOrigins(user, "d1", "s1");
		expect(await collections.codeMessageOrigins.countDocuments({ userId: user })).toBe(1);
	});

	it("has an index on user, computer and session, and a 90-day expiry", async () => {
		const indexes = await collections.codeMessageOrigins.indexes();
		expect(
			indexes.some((i) => Object.keys(i.key).slice(0, 3).join() === "userId,deviceId,sessionId")
		).toBe(true);
		expect(indexes.find((i) => i.key.at === 1)?.expireAfterSeconds).toBe(90 * 24 * 60 * 60);
	});

	it("is in the erasure and merge registry: moves with a merge, goes with the account", async () => {
		user = new ObjectId();
		const target = new ObjectId();
		const entry = USER_KEYED_COLLECTIONS.find((c) => c.name === "codeMessageOrigins");
		expect(entry).toBeDefined();
		expect(entry).toMatchObject({ eraseRule: "by-owner", ownerField: "userId" });
		await recordPromptOrigin(where(), "m1", { origin: "typed" });
		await entry?.merge(user, target);
		expect(await collections.codeMessageOrigins.countDocuments({ userId: target })).toBe(1);
		await entry?.erase(target, { conversationIds: [] });
		expect(await collections.codeMessageOrigins.countDocuments({ userId: target })).toBe(0);
	});
});
