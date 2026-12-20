import { beforeAll, describe, expect, it } from "vitest";
import { collections, Database, ready } from "#lib/server/database.ts";
import { dropProjectAgentProfiles } from "./dropProjectAgentProfiles";

describe("dropProjectAgentProfiles", () => {
	beforeAll(async () => {
		await ready;
	});

	it("drops the old collection once, and is quiet when it is already gone", async () => {
		const db = (await Database.getInstance()).getClient().db(collections.conversations.dbName);
		await db.collection("projectAgentProfiles").deleteMany({});
		await db.collection("projectAgentProfiles").insertOne({ projectId: "p", userId: "u" });
		expect(await dropProjectAgentProfiles(db)).toBe(true);
		expect(await db.listCollections({ name: "projectAgentProfiles" }).toArray()).toHaveLength(0);
		expect(await dropProjectAgentProfiles(db)).toBe(false);
	});
});
