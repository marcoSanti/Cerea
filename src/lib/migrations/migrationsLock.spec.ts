/** The runner and its lock: a lock left by a killed process, and two processes starting at once. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const ran = vi.hoisted(() => ({ count: 0 }));

vi.mock("./routines", () => ({
	activeMigrations: () => [
		{
			_id: new ObjectId("000000000000000000000abc"),
			name: "a slow counting migration",
			up: async () => {
				ran.count++;
				await new Promise((resolve) => setTimeout(resolve, 500));
				return true;
			},
		},
	],
}));

const { checkAndRunMigrations } = await import("./migrations");
const { Semaphores } = await import("#lib/types/Semaphore.ts");
const dbm = await import("#lib/server/database.ts");

beforeAll(async () => {
	await dbm.ready;
	// The lock is the unique index on `key`; `database.ts` creates it without awaiting.
	await dbm.collections.semaphores.createIndex({ key: 1 }, { unique: true });
}, 60_000);
afterEach(async () => {
	ran.count = 0;
	await dbm.collections.semaphores.deleteMany({});
	await dbm.collections.migrationResults.deleteMany({});
});

const result = () =>
	dbm.collections.migrationResults.findOne({ _id: new ObjectId("000000000000000000000abc") });

describe("the migration runner and its lock", () => {
	it("runs what is left once the lock row of a killed process is gone", async () => {
		const _id = new ObjectId();
		await dbm.collections.semaphores.insertOne({
			_id,
			key: Semaphores.MIGRATION,
			createdAt: new Date(),
			updatedAt: new Date(),
			deleteAt: new Date(Date.now() + 60_000),
		});
		const running = checkAndRunMigrations();
		await new Promise((resolve) => setTimeout(resolve, 1500));
		expect(ran.count).toBe(0);
		// What the TTL monitor does.
		await dbm.collections.semaphores.deleteOne({ _id });
		await running;
		expect(ran.count).toBe(1);
		expect((await result())?.status).toBe("success");
		expect(await dbm.collections.semaphores.countDocuments({})).toBe(0);
	}, 20_000);

	it("runs a migration once when two processes start at once", async () => {
		await Promise.all([checkAndRunMigrations(), checkAndRunMigrations()]);
		expect(ran.count).toBe(1);
		expect((await result())?.status).toBe("success");
		expect(await dbm.collections.semaphores.countDocuments({})).toBe(0);
	}, 20_000);
});
