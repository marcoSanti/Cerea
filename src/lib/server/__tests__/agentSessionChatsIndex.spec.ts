import { describe, expect, it } from "vitest";
import { Database, ready } from "#lib/server/database.ts";

await ready;

describe("the session-to-chat rows' expiry on an existing deployment", () => {
	it("drops the old TTL on updatedAt, which would take owned rows", async () => {
		const database = await Database.getInstance();
		const rows = database.getCollections().agentSessionChats;
		const ttl = async () =>
			(await rows.indexes())
				.filter((index) => index.expireAfterSeconds !== undefined)
				.map((index) => Object.keys(index.key).join());
		await expect.poll(ttl).toEqual(["expiresAt"]);
		await rows.createIndex({ updatedAt: 1 }, { expireAfterSeconds: 2_592_000 });
		// A start against this database again.
		await (database as unknown as { initDatabase(): Promise<void> }).initDatabase();
		await expect.poll(ttl).toEqual(["expiresAt"]);
	});
});
