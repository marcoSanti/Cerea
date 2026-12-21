/**
 * ADR 0161 step 1 for the background collections, projects and knowledge: with the re-key on, a
 * user's rows are found under both keys, new rows take the person key, erase and merge cover both,
 * and another user's rows are never matched.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/identity/gatewayLogin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/identity/gatewayLogin.ts")>()),
	isGatewayPreset: () => true,
}));

const dbm = await import("#lib/server/database.ts");
const { ready } = dbm;
const personKey = await import("#lib/server/identity/personKey.ts");
const { PERSON_KEY_MIGRATION_ID } = await import("#lib/types/PersonKeyMigration.ts");
const { USER_KEYED_COLLECTIONS } = await import("./userKeyedCollections");
const tasks = await import("#lib/server/backgroundTasks/store.ts");

const entryFor = (name: string) => {
	const entry = USER_KEYED_COLLECTIONS.find((e) => e.name === name);
	if (!entry) throw new Error(`no ${name} entry`);
	return entry;
};

type Person = { _id: ObjectId; gatewayUserId: string };

async function seedUser(gatewayUserId: string): Promise<Person> {
	const user = {
		_id: new ObjectId(),
		createdAt: new Date(),
		updatedAt: new Date(),
		name: gatewayUserId,
		hfUserId: new ObjectId().toString(),
		gatewayUserId,
	};
	await dbm.collections.users.insertOne(user as never);
	return user;
}

let a: Person;
let b: Person;

beforeAll(async () => {
	await ready;
}, 60_000);
beforeEach(async () => {
	a = await seedUser("gw-a");
	b = await seedUser("gw-b");
	personKey.setPersonKeyMigrationEnabledForTests(true);
	await dbm.collections.personKeyMigration.insertOne({
		_id: PERSON_KEY_MIGRATION_ID,
		state: "running",
		mode: "gateway",
		startedAt: new Date(),
		updatedAt: new Date(),
		targets: {},
	} as never);
});
afterEach(async () => {
	personKey.setPersonKeyMigrationEnabledForTests(undefined);
	for (const c of ["users", "personKeyMigration", "backgroundTasks", "chatWakes"] as const)
		await dbm.collections[c].deleteMany({});
});

async function seedRow(collection: "backgroundTasks" | "chatWakes", userId: ObjectId | string) {
	const _id = new ObjectId();
	await dbm.collections[collection].insertOne({
		_id,
		userId,
		conversationId: new ObjectId(),
		state: "needs_user",
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	return _id;
}

describe("background tasks and wakes under two keys", () => {
	it("reads a task under either key, and never another user's", async () => {
		const old = await seedRow("backgroundTasks", a._id);
		const keyed = await seedRow("backgroundTasks", a.gatewayUserId);
		for (const id of [old, keyed]) {
			expect((await tasks.getTask(a._id, id))?._id.equals(id)).toBe(true);
			expect(await tasks.getTask(b._id, id)).toBeNull();
			expect(await tasks.cancelTask(b._id, id)).toBeNull();
		}
		const { task } = await tasks.createTask({
			userId: a._id,
			conversationId: new ObjectId(),
			title: "t",
			task: "t",
			tools: [],
			budgets: { maxSteps: 1, maxTokens: 1, timeoutMs: 1 },
		});
		expect(task.userId).toBe("gw-a");
	});

	it.each(["backgroundTasks", "chatWakes"] as const)(
		"erases, counts and merges %s under both keys",
		async (name) => {
			await seedRow(name, a._id);
			await seedRow(name, a.gatewayUserId);
			await seedRow(name, b._id);
			await seedRow(name, b.gatewayUserId);
			const entry = entryFor(name);
			const target = await seedUser("gw-target");
			expect(await entry.count?.(a._id, { conversationIds: [] })).toBe(2);
			expect(await entry.merge(a._id, target._id)).toBe(2);
			expect(await dbm.collections[name].countDocuments({ userId: "gw-target" })).toBe(2);
			expect(await entry.erase(target._id, { conversationIds: [] })).toBe(2);
			expect(await dbm.collections[name].countDocuments({})).toBe(2);
		}
	);
});
