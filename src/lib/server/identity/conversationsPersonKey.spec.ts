/**
 * ADR 0161 step 1 for `conversations`: the owner is an `ObjectId` or a person key. With the re-key
 * off the filters are the ones they were; with it on a user's chats are found under both keys,
 * new rows take the person key, and another user's chats are never matched.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/identity/gatewayLogin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/identity/gatewayLogin.ts")>()),
	isGatewayPreset: () => true,
}));

const dbm = await import("#lib/server/database.ts");
const { ready } = dbm;
const { authCondition } = await import("#lib/server/auth.ts");
const { ownerCondition } = await import("#lib/server/identity/ownerCondition.ts");
const personKey = await import("#lib/server/identity/personKey.ts");
const { PERSON_KEY_MIGRATION_ID } = await import("#lib/types/PersonKeyMigration.ts");
const { USER_KEYED_COLLECTIONS } = await import("./userKeyedCollections");
const { resolveConversation } = await import("#lib/server/api/utils/resolveConversation.ts");
const listRoute = await import("../../../routes/api/v2/conversations/+server");

const entry = USER_KEYED_COLLECTIONS.find((e) => e.name === "conversations");
if (!entry) throw new Error("no conversations entry");

type Person = { _id: ObjectId; gatewayUserId: string };

async function seedUser(gatewayUserId: string): Promise<Person> {
	const user = {
		_id: new ObjectId(),
		createdAt: new Date(),
		updatedAt: new Date(),
		name: "n",
		username: "n",
		hfUserId: new ObjectId().toString(),
		gatewayUserId,
	};
	await dbm.collections.users.insertOne(user as never);
	return user;
}

const localsOf = (user: Person) =>
	({ user, sessionId: "s-" + user.gatewayUserId, isAdmin: false }) as unknown as App.Locals;

async function seedChat(userId: ObjectId | string, title: string, content = "hello") {
	const _id = new ObjectId();
	await dbm.collections.conversations.insertOne({
		_id,
		userId,
		title,
		model: "m",
		messages: [{ id: "1", from: "user", content, children: [] }],
		createdAt: new Date(),
		updatedAt: new Date(),
		lastActivityAt: new Date(),
	} as never);
	return _id;
}

async function listTitles(user: Person, query = ""): Promise<string[]> {
	const response = await listRoute.GET({
		locals: localsOf(user),
		url: new URL(`http://localhost/api/v2/conversations${query}`),
	} as never);
	const { default: superjson } = await import("superjson");
	const body = superjson.parse<{ conversations: { title: string }[] }>(await response.text());
	return body.conversations.map((c) => c.title).sort();
}

async function openWindow() {
	await dbm.collections.personKeyMigration.insertOne({
		_id: PERSON_KEY_MIGRATION_ID,
		state: "running",
		mode: "gateway",
		startedAt: new Date(),
		updatedAt: new Date(),
		targets: {},
	} as never);
}

let a: Person;
let b: Person;

beforeAll(async () => {
	await ready;
}, 60_000);
beforeEach(async () => {
	a = await seedUser("gw-a");
	b = await seedUser("gw-b");
});
afterEach(async () => {
	personKey.setPersonKeyMigrationEnabledForTests(undefined);
	await dbm.collections.personKeyMigration.deleteMany({});
	await dbm.collections.users.deleteMany({});
	await dbm.collections.conversations.deleteMany({});
});

describe("conversations with the re-key off", () => {
	it("keeps the filters, the writes and the reads as they were", async () => {
		expect(ownerCondition(localsOf(a))).toStrictEqual(authCondition(localsOf(a)));
		const anonymous = { sessionId: "x" } as App.Locals;
		expect(ownerCondition(anonymous)).toStrictEqual(authCondition(anonymous));
		expect(await personKey.writeOwnerKey(a._id)).toBe(a._id);

		await seedChat(a._id, "mine");
		// A row under the person key is not looked for while the re-key is off.
		await seedChat(a.gatewayUserId, "keyed");
		expect(await listTitles(a)).toEqual(["mine"]);
	});
});

describe("conversations with the re-key on", () => {
	beforeEach(async () => {
		personKey.setPersonKeyMigrationEnabledForTests(true);
		await openWindow();
	});

	it("finds a user's chats under both keys, in the list, the search and by id", async () => {
		const old = await seedChat(a._id, "old zebra", "giraffe");
		const keyed = await seedChat(a.gatewayUserId, "new", "giraffe");
		await seedChat(b._id, "theirs", "giraffe");
		await seedChat(b.gatewayUserId, "theirs too", "giraffe");

		expect(await listTitles(a)).toEqual(["new", "old zebra"]);
		expect(await listTitles(a, "?q=giraffe&content=1")).toEqual(["new", "old zebra"]);
		for (const id of [old, keyed]) {
			const conv = await resolveConversation(id.toString(), localsOf(a));
			expect(conv._id.equals(id)).toBe(true);
			await expect(resolveConversation(id.toString(), localsOf(b))).rejects.toMatchObject({
				status: 403,
			});
		}
	});

	it("writes the person key, and a write does not duplicate the row", async () => {
		expect(await personKey.writeOwnerKey(a._id)).toBe("gw-a");
		const old = await seedChat(a._id, "old");
		await dbm.collections.conversations.updateOne(
			{ _id: old, ...ownerCondition(localsOf(a)) },
			{ $set: { title: "renamed" } }
		);
		expect(await dbm.collections.conversations.countDocuments({})).toBe(1);
	});

	it("erases and counts both keys, and only that user's", async () => {
		await seedChat(a._id, "1");
		await seedChat(a.gatewayUserId, "2");
		await seedChat(b._id, "3");
		await seedChat(b.gatewayUserId, "4");
		expect(await entry.count?.(a._id, { conversationIds: [] })).toBe(2);
		expect(await entry.erase(a._id, { conversationIds: [] })).toBe(2);
		expect(await dbm.collections.conversations.countDocuments({})).toBe(2);
		expect(await listTitles(b)).toEqual(["3", "4"]);
	});

	it("merges a stray's chats under both keys onto the target's person key", async () => {
		const target = await seedUser("gw-target");
		await seedChat(a._id, "1");
		await seedChat(a.gatewayUserId, "2");
		await seedChat(b._id, "3");
		expect(await entry.merge(a._id, target._id)).toBe(2);
		expect(await dbm.collections.conversations.countDocuments({ userId: "gw-target" })).toBe(2);
		expect(await dbm.collections.conversations.countDocuments({ userId: b._id })).toBe(1);
	});

	it("tells whose row it is without matching another user", () => {
		expect(personKey.isKeyOfUser(a._id, a)).toBe(true);
		expect(personKey.isKeyOfUser("gw-a", a)).toBe(true);
		expect(personKey.isKeyOfUser("gw-b", a)).toBe(false);
		expect(personKey.isKeyOfUser(b._id, a)).toBe(false);
		expect(personKey.isKeyOfUser(a._id.toHexString(), b)).toBe(false);
	});
});
