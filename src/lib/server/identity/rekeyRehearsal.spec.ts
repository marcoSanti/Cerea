/**
 * A rehearsal of the re-key (ADR 0161) on a seeded database: how long it takes, a crash halfway and
 * the resume, a second run that does nothing, and the counts at the end. Not part of a normal run:
 *
 *   PERSON_KEY_REHEARSAL=1 npx vitest run --project=server src/lib/server/identity/rekeyRehearsal
 *
 * `PERSON_KEY_REHEARSAL_ROWS` (default 200000) and `PERSON_KEY_REHEARSAL_USERS` (default 200) set the
 * size. It prints the figures; `docs/dev/person-key.md` records one run's.
 */
import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Collection, type Document } from "mongodb";

vi.mock("#lib/server/identity/gatewayLogin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/identity/gatewayLogin.ts")>()),
	isGatewayPreset: () => true,
}));

const dbm = await import("#lib/server/database.ts");
const h = await import("./restPersonKey.testHelpers.ts");
const personKey = await import("./personKey.ts");
const rekey = await import("./rekeyPersonKey.ts");

const ROWS = Number(process.env.PERSON_KEY_REHEARSAL_ROWS ?? 200_000);
const USERS = Number(process.env.PERSON_KEY_REHEARSAL_USERS ?? 200);

/** Where the rows go, as a share of the total: the logs and the conversations are what grows. */
const SHARES: [collection: string, share: number][] = [
	["conversations", 0.2],
	["messageEvents", 0.2],
	["codeAudit", 0.15],
	["agentReviewLog", 0.1],
	["scheduleRuns", 0.1],
	["generations", 0.08],
	["codeExecutionOutputs", 0.07],
	["toolRuns", 0.04],
	["sessions", 0.03],
	["memories", 0.02],
	["codeRelayEvents", 0.01],
];

const raw = async (name: string): Promise<Collection<Document>> =>
	(await dbm.Database.getInstance()).rawCollection(name);

const seconds = (from: number) => ((performance.now() - from) / 1000).toFixed(1);

describe.skipIf(!process.env.PERSON_KEY_REHEARSAL)("a rehearsal of the re-key", () => {
	it(
		"survives a crash halfway, ends with nothing left and runs once",
		{ timeout: 1_800_000 },
		async () => {
			await dbm.ready;
			const users = Array.from({ length: USERS }, (_, i) => ({
				_id: new ObjectId(),
				hfUserId: `u${i}`,
				// One in twenty has not signed in since the gateway linked accounts.
				...(i % 20 === 19 ? {} : { gatewayUserId: `gw-${i}` }),
			}));
			await dbm.collections.users.insertMany(users as never);
			const mapped = users.filter((u) => u.gatewayUserId);

			let at = performance.now();
			const totals: Record<string, number> = {};
			for (const [name, share] of SHARES) {
				const coll = await raw(name);
				const count = Math.round(ROWS * share);
				totals[name] = count;
				for (let i = 0; i < count; i += 5000) {
					await coll.insertMany(
						Array.from({ length: Math.min(5000, count - i) }, (_, j) => {
							const n = i + j;
							const unique = `${name}-${n}`;
							return {
								userId: users[n % USERS]._id,
								conversationId: new ObjectId(),
								sessionId: unique,
								generationId: unique,
								messageId: unique,
								title: "a conversation",
								content: "x".repeat(200),
								createdAt: new Date(),
								updatedAt: new Date(),
							};
						})
					);
				}
			}
			for (const user of users) {
				await (await raw("settings")).insertOne({ userId: user._id });
				await (await raw("scheduleCounts")).insertOne({ _id: user._id, count: 0 });
				await (await raw("connectorSwitches")).insertOne({ userId: user._id, off: [] });
				await dbm.collections.blobStore.put(
					"files",
					{ filename: `knowledge-${user._id}`, metadata: { owner: user._id.toString() } },
					Buffer.from("k")
				);
			}
			console.log(`seeded ${ROWS} rows for ${USERS} users in ${seconds(at)} s`);

			personKey.setPersonKeyMigrationEnabledForTests(true);
			// Crash after half the batches.
			const half = Math.floor(ROWS / rekey.DEFAULT_BATCH_SIZE / 2);
			let batches = 0;
			at = performance.now();
			await expect(
				rekey.runPersonKeyMigration({
					// Row batches only: the blob steps save once per owner.
					afterBatch: (target) => {
						if (target.blob || target.cas) return;
						if (++batches === half) throw new Error("killed");
					},
				})
			).rejects.toThrow("killed");
			console.log(`crashed after ${batches} batches, ${seconds(at)} s`);
			expect(await personKey.personKeyWindowOpen()).toBe(true);

			at = performance.now();
			const result = await rekey.runPersonKeyMigration();
			console.log(`resumed and finished in ${seconds(at)} s: ${result.state}`);
			expect(result.state).toBe("done");
			expect(result.pendingUsers).toBe(USERS - mapped.length);

			at = performance.now();
			expect(await rekey.countUnmigrated()).toEqual({});
			console.log(`counting what is left (also each later start) took ${seconds(at)} s`);

			at = performance.now();
			const again = await rekey.runPersonKeyMigration({
				afterBatch: () => {
					throw new Error("a finished run rewrites nothing");
				},
			});
			console.log(`second run, nothing to do: ${seconds(at)} s`);
			expect(again).toEqual(result);

			const ids = mapped.map((u) => u._id);
			const keys = mapped.map((u) => u.gatewayUserId);
			const unmapped = users.filter((u) => !u.gatewayUserId).map((u) => u._id);
			for (const [name] of SHARES) {
				const coll = await raw(name);
				const final = {
					total: await coll.countDocuments({}),
					personKey: await coll.countDocuments({ userId: { $in: keys } } as Document),
					oldMapped: await coll.countDocuments({ userId: { $in: ids } }),
					unmapped: await coll.countDocuments({ userId: { $in: unmapped } }),
				};
				console.log(name, JSON.stringify(final));
				expect(final.total).toBe(totals[name]);
				expect(final.oldMapped).toBe(0);
				expect(final.personKey + final.unmapped).toBe(totals[name]);
			}
			await h.disableRekey();
		}
	);
});
