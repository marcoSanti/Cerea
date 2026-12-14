import type { Db } from "mongodb";

/**
 * The project agent profile was removed (ADR 0106, amendment 2026-12-14): one set of personal
 * defaults now applies to every new coding session. Nothing reads `projectAgentProfiles` any
 * more; this drops what is still stored so it does not sit in the database for ever.
 *
 * Idempotent, and run at boot from `Database.initDatabase` like `dropPerModelPrompts`. A missing
 * collection is not an error: returns whether a collection was dropped.
 */
export async function dropProjectAgentProfiles(db: Db): Promise<boolean> {
	const exists = (await db.listCollections({ name: "projectAgentProfiles" }).toArray()).length > 0;
	if (!exists) return false;
	await db.collection("projectAgentProfiles").drop();
	return true;
}
