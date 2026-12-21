/**
 * ADR 0161 step 1 is done when every collection the re-key rewrites is handled under both keys. This
 * walks `PERSON_KEY_PLAN`, so a collection added to it without a dual-key registry entry fails here:
 * a user's rows are written under each of their keys and a merge has to take every one of them.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Collection, type Document } from "mongodb";

vi.mock("#lib/server/identity/gatewayLogin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/identity/gatewayLogin.ts")>()),
	isGatewayPreset: () => true,
}));

const dbm = await import("#lib/server/database.ts");
const h = await import("./restPersonKey.testHelpers.ts");
const { PERSON_KEY_PLAN } = await import("./personKeyPlan.ts");

type Person = import("./restPersonKey.testHelpers.ts").Person;
let a: Person;
let b: Person;

/** Plan targets a merge does not move, and why. Adding one needs a reason as good. */
const NOT_MOVED_BY_MERGE: Record<string, string> = {
	// `mergeFileRegistry` takes the stray's key as given: alias work (`docs/dev/person-key.md`).
	"fileRegistry:userId": "alias work",
	// Who did it, on a row whose owner is another field.
	"codeRelayTickets:approvedBy": "attribution",
	"knowledgeDocuments:assistantAdded/userId": "attribution",
};

/** Targets in the blob store (`blob`, `cas`) are not documents with a field; their specs are their own. */
const walked = Object.entries(PERSON_KEY_PLAN).flatMap(([name, targets]) => {
	if (!Array.isArray(targets)) return [];
	// A conversation-keyed entry moves nothing on a merge (its rows follow their conversation),
	// and the schedule counter is rebuilt from the schedules.
	const rule = h.entryFor(name).mergeRule;
	if (rule === "follows-conversation" || rule === "no-op") return [];
	return targets
		.filter((target) => !target.blob && !target.cas && !NOT_MOVED_BY_MERGE[target.id])
		.map((target) => ({ name, collection: target.collection, field: target.field }));
});

const UNIQUE_FIELDS = [
	"connectorId",
	"deviceId",
	"elicitationId",
	"endpoint",
	"generationId",
	"machineId",
	"name",
	"nameKey",
	"parkedCallId",
	"path",
	"runId",
	"scopeKey",
	"sessionId",
	"slot",
	"start",
	"state",
	"tokenHash",
	"uploadId",
];

const nested = (field: string, value: unknown): Document =>
	field
		.split(".")
		.reverse()
		.reduce<unknown>((inner, key) => ({ [key]: inner }), value) as Document;

const rows = async (name: string): Promise<Collection<Document>> =>
	(await dbm.Database.getInstance()).rawCollection(name);

beforeAll(async () => {
	await dbm.ready;
}, 60_000);
beforeEach(async () => {
	a = await h.seedUser("gw-a");
	b = await h.seedUser("gw-b");
	await h.enableRekey();
});
afterEach(async () => {
	await h.disableRekey();
	for (const { collection } of walked) await (await rows(collection)).deleteMany({});
});

describe("every collection of the re-key plan", () => {
	it.each(walked)("$name merges $field under both of a user's keys", async (target) => {
		const collection = await rows(target.collection);
		for (const owner of [a._id, a.gatewayUserId, b.gatewayUserId]) {
			const key = target.name === "withheldDownloadTokens" ? owner.toString() : owner;
			const unique = new ObjectId().toString();
			await collection.insertOne({
				// Fields some unique index names; distinct so that only the owner is under test.
				...Object.fromEntries(UNIQUE_FIELDS.map((field) => [field, unique])),
				conversationId: new ObjectId(),
				...nested(target.field, key),
			});
		}
		const mine = { [target.field]: { $in: [a._id, a._id.toString(), a.gatewayUserId] } };
		expect(await collection.countDocuments(mine)).toBe(2);
		await h.entryFor(target.name).merge(a._id, b._id);
		expect(await collection.countDocuments(mine)).toBe(0);
	});
});
