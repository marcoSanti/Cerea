/**
 * The safety of turning the re-key on (ADR 0161): it is `done` only when no row of a mapped user is
 * left under the old key, a `done` record is reopened when one appears, unfinished merges are
 * finished, and the file registry merges under both keys.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/identity/gatewayLogin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/identity/gatewayLogin.ts")>()),
	isGatewayPreset: () => true,
}));

const dbm = await import("#lib/server/database.ts");
const h = await import("./restPersonKey.testHelpers.ts");
const personKey = await import("./personKey.ts");
const rekey = await import("./rekeyPersonKey.ts");
const { mergeFileRegistry } = await import("#lib/server/transfer/fileRegistry.ts");
const { PERSON_KEY_MIGRATION_ID } = await import("#lib/types/PersonKeyMigration.ts");

type Person = import("./restPersonKey.testHelpers.ts").Person;
let a: Person;
let b: Person;

const record = () => dbm.collections.personKeyMigration.findOne({ _id: PERSON_KEY_MIGRATION_ID });
const memory = (userId: ObjectId | string) =>
	dbm.collections.memories.insertOne({ _id: new ObjectId(), userId, content: "c" } as never);
const memoryOwners = async () =>
	(await dbm.collections.memories.find().toArray()).map((r) => String(r.userId)).sort();

beforeAll(async () => {
	await dbm.ready;
}, 60_000);
beforeEach(async () => {
	a = await h.seedUser("gw-a");
	b = await h.seedUser("gw-b");
	personKey.setPersonKeyMigrationEnabledForTests(true);
});
afterEach(async () => {
	await h.disableRekey();
	for (const name of ["memories", "fileRegistry", "connectorSwitches"] as const) {
		await dbm.collections[name].deleteMany({});
	}
});

describe("a row left under the account id", () => {
	it("written after its target finished is picked up by the next pass of the same run", async () => {
		await memory(a._id);
		let late = 1;
		const result = await rekey.runPersonKeyMigration({
			beforeCount: async () => {
				if (late-- > 0) await memory(a._id);
			},
		});
		expect(result.state).toBe("done");
		expect(await memoryOwners()).toEqual(["gw-a", "gw-a"]);
	});

	it("that keeps coming keeps the record incomplete and the window open, then a later run finishes", async () => {
		const result = await rekey.runPersonKeyMigration({ beforeCount: () => memory(a._id).then() });
		expect(result.state).toBe("incomplete");
		expect(result.leftovers).toEqual({ "memories:userId": 1 });
		expect(await personKey.personKeyWindowOpen()).toBe(true);
		// Visible by person key meanwhile.
		expect(
			await dbm.collections.memories.countDocuments({
				userId: await personKey.ownerFilterValue("gw-a"),
			})
		).toBe(3);

		const after = await rekey.runPersonKeyMigration();
		expect(after.state).toBe("done");
		expect(after.leftovers).toBeUndefined();
		expect(await memoryOwners()).toEqual(["gw-a", "gw-a", "gw-a"]);
		expect(await personKey.ownerKeysFor("gw-a")).toEqual(["gw-a"]);
	});

	it("found after the record said done reopens it", async () => {
		await rekey.runPersonKeyMigration();
		await memory(b._id);
		expect(await rekey.countUnmigrated()).toEqual({ "memories:userId": 1 });
		const seen: string[] = [];
		const again = await rekey.runPersonKeyMigration({
			beforeCount: async () => void seen.push((await record())?.state ?? ""),
		});
		expect(seen).toEqual(["running"]);
		expect(again.state).toBe("done");
		expect(await memoryOwners()).toEqual(["gw-b"]);
		expect(again.targets["memories:userId"].rewritten).toBe(1);
	});

	it("does nothing on a second run of a finished one", async () => {
		await memory(a._id);
		const first = await rekey.runPersonKeyMigration();
		const second = await rekey.runPersonKeyMigration({
			afterBatch: () => {
				throw new Error("nothing should run");
			},
		});
		expect(second).toEqual(first);
	});

	it("keeps a user flagged when their own re-key leaves one", async () => {
		await memory(a._id);
		await dbm.collections.users.updateOne({ _id: a._id }, { $set: { personKeyPending: true } });
		expect(await rekey.rekeyUser(a, { beforeCount: () => memory(a._id).then() })).toBe(false);
		expect((await dbm.collections.users.findOne({ _id: a._id }))?.personKeyPending).toBe(true);
		expect(await rekey.rekeyUser(a)).toBe(true);
		expect((await dbm.collections.users.findOne({ _id: a._id }))?.personKeyPending).toBeUndefined();
	});
});

describe("a merge that stopped midway", () => {
	const stray = async (mergedInto: ObjectId) => {
		const _id = new ObjectId();
		await dbm.collections.users.insertOne({
			_id,
			hfUserId: _id.toString(),
			gatewayUserId: `gw-${_id}`,
			mergedInto,
			mergeState: "moving",
		} as never);
		return _id;
	};
	const switches = (userId: ObjectId, off: string) =>
		dbm.collections.connectorSwitches.insertOne({
			_id: new ObjectId(),
			userId,
			off: [off],
		} as never);

	it("is finished after the rewrite, the target's own row winning", async () => {
		const gone = await stray(a._id);
		await memory(gone);
		await switches(gone, "stray");
		await switches(a._id, "target");

		const result = await rekey.runPersonKeyMigration();

		expect(result.state).toBe("done");
		expect(await dbm.collections.users.findOne({ _id: gone })).toBeNull();
		expect(await memoryOwners()).toEqual(["gw-a"]);
		expect(await dbm.collections.connectorSwitches.find().toArray()).toMatchObject([
			{ userId: "gw-a", off: ["target"] },
		]);
	});

	it("follows a chain to the surviving account", async () => {
		const middle = await stray(a._id);
		const first = await stray(middle);
		await memory(first);
		await rekey.runPersonKeyMigration();
		expect(await memoryOwners()).toEqual(["gw-a"]);
		expect(await dbm.collections.users.countDocuments({})).toBe(2);
	});

	it("with no target left fails the run and leaves the window open", async () => {
		await stray(new ObjectId());
		await expect(rekey.runPersonKeyMigration()).rejects.toThrow("no surviving target");
		expect((await record())?.state).toBe("failed");
		expect(await personKey.personKeyWindowOpen()).toBe(true);
	});
});

describe("merging the file registry", () => {
	const version = (sha: string, at: number) => ({
		sha256: sha.repeat(64),
		size: 1,
		mime: "text/plain",
		at: new Date(at),
	});
	const file = (userId: ObjectId | string, path: string, sha: string, at = 1) =>
		dbm.collections.fileRegistry.insertOne({
			_id: new ObjectId(),
			userId,
			scopeKey: "s",
			scope: { kind: "conversation", conversationId: "c" },
			path,
			provenance: "agent",
			versions: [version(sha, at)],
			createdAt: new Date(),
			updatedAt: new Date(),
		} as never);

	it("moves the stray's files from either key onto the target's person key", async () => {
		await h.enableRekey();
		await file(a._id, "old", "1");
		await file(a.gatewayUserId, "new", "2");
		await file(a.gatewayUserId, "both", "3", 2);
		await file(b._id, "both", "4", 1);

		await mergeFileRegistry(a._id, b._id);

		const rows = await dbm.collections.fileRegistry.find().sort({ path: 1 }).toArray();
		expect(rows.map((r) => [r.path, r.versions.length])).toEqual([
			["both", 2],
			["new", 1],
			["old", 1],
		]);
		// The target's own row under its account id keeps its key; the moved ones take the person key.
		expect(rows.map((r) => String(r.userId))).toEqual([String(b._id), "gw-b", "gw-b"]);
	});
});

describe("the test switches", () => {
	it("force the state without a record", async () => {
		personKey.forcePersonKeyStateForTests("running");
		expect(await personKey.personKeyWindowOpen()).toBe(true);
		personKey.forcePersonKeyStateForTests("done");
		expect(await personKey.personKeyWindowOpen()).toBe(false);
		expect(await personKey.writeOwnerKey(a._id)).toBe("gw-a");
	});

	it("refuse outside a test run", () => {
		const mode = import.meta.env.MODE;
		import.meta.env.MODE = "production";
		try {
			expect(() => personKey.forcePersonKeyStateForTests("done")).toThrow("test run only");
			expect(() => personKey.setPersonKeyMigrationEnabledForTests(true)).toThrow("test run only");
		} finally {
			import.meta.env.MODE = mode;
		}
	});
});
