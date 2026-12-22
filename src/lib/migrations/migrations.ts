import type { MongoClient } from "mongodb";
import { Database } from "#lib/server/database.ts";
import { activeMigrations } from "./routines";
import { acquireLock, releaseLock, isDBLocked, refreshLock } from "./lock";
import { Semaphores } from "#lib/types/Semaphore.ts";
import { logger } from "#lib/server/logger.ts";

export async function checkAndRunMigrations() {
	const migrations = activeMigrations();
	// make sure all GUIDs are unique
	if (new Set(migrations.map((m) => m._id.toString())).size !== migrations.length) {
		throw new Error("Duplicate migration GUIDs found.");
	}

	logger.debug("[MIGRATIONS] Begin check...");

	// connect to the database
	const connectedClient = await (await Database.getInstance()).getClient().connect();

	// The lock may be held by a live instance, or left behind by a killed one until its TTL removes
	// it. Either way: wait for it to go, then take it and look at what is left to run. A healthy
	// holder leaves nothing behind, so the second instance finds the work done; after a killed one,
	// the restarted process runs what it did not.
	let lockId = await acquireLock(Semaphores.MIGRATION);
	while (!lockId) {
		logger.debug(
			"[MIGRATIONS] Another instance already has the lock. Waiting for DB to be unlocked."
		);
		do {
			await new Promise((resolve) => setTimeout(resolve, 1000));
		} while (await isDBLocked(Semaphores.MIGRATION));
		lockId = await acquireLock(Semaphores.MIGRATION);
	}
	const heldLock = lockId;

	// once here, we have the lock
	// make sure to refresh it regularly while it's running
	const refreshInterval = setInterval(async () => {
		await refreshLock(Semaphores.MIGRATION, heldLock);
	}, 1000 * 10);

	try {
		await runMigrations(migrations, connectedClient);
	} finally {
		clearInterval(refreshInterval);
		await releaseLock(Semaphores.MIGRATION, heldLock);
	}
}

/** Runs what has no result yet (and what runs every time). Call it only while holding the lock. */
async function runMigrations(
	migrations: ReturnType<typeof activeMigrations>,
	connectedClient: MongoClient
) {
	// Read under the lock: another instance may have run them since this one started.
	const migrationResults = await (
		await Database.getInstance()
	)
		.getCollections()
		.migrationResults.find()
		.toArray();

	// iterate over all migrations
	for (const migration of migrations) {
		// check if the migration has already been applied
		const shouldRun =
			migration.runEveryTime ||
			!migrationResults.find((m) => m._id.toString() === migration._id.toString());

		// check if the migration has already been applied
		if (!shouldRun) {
			logger.debug(`[MIGRATIONS] "${migration.name}" already applied. Skipping...`);
		} else {
			// otherwise all is good and we can run the migration
			logger.debug(
				`[MIGRATIONS] "${migration.name}" ${
					migration.runEveryTime ? "should run every time" : "not applied yet"
				}. Applying...`
			);

			await (await Database.getInstance()).getCollections().migrationResults.updateOne(
				{ _id: migration._id },
				{
					$set: {
						name: migration.name,
						status: "ongoing",
					},
				},
				{ upsert: true }
			);

			const session = connectedClient.startSession();
			let result = false;

			try {
				await session.withTransaction(async () => {
					result = await migration.up(await Database.getInstance());
				});
			} catch (e) {
				logger.error(e, `[MIGRATIONS]  "${migration.name}" failed!`);
			} finally {
				await session.endSession();
			}

			await (await Database.getInstance()).getCollections().migrationResults.updateOne(
				{ _id: migration._id },
				{
					$set: {
						name: migration.name,
						status: result ? "success" : "failure",
					},
				},
				{ upsert: true }
			);
		}
	}

	logger.debug("[MIGRATIONS] All migrations applied. Releasing lock");
}
