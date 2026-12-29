/** The sweep's part for what a deleted chat left behind: sub-agent transcripts, asks, turn states. */
import { ObjectId } from "mongodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { cleanupTestData } from "#lib/server/api/__tests__/testHelpers.ts";
import { deleteTurnRecords } from "#lib/server/generation/turnRecords.ts";
import { turnAwaitingInput, turnRunning } from "#lib/server/generation/turnState.ts";
import { sweepKnowledgeOrphans } from "./orphanSweep";

beforeAll(async () => {
	await ready;
});

beforeEach(async () => {
	await cleanupTestData();
	await collections.subAgentTranscripts.deleteMany({});
	await collections.mcpElicitations.deleteMany({});
	await collections.turnStates.deleteMany({});
});

const DAY = 86_400_000;

async function keep(conversationId: ObjectId, uuid: string, ageMs: number) {
	const at = new Date(Date.now() - ageMs);
	await collections.subAgentTranscripts.insertOne({
		_id: new ObjectId(),
		conversationId,
		messageId: "m1",
		uuid,
		title: "t",
		model: "m",
		status: "done",
		entries: [],
		createdAt: at,
		updatedAt: at,
	});
}

describe("orphaned sub-agent transcripts", () => {
	it("are listed by conversation from the index alone, reading no transcript", async () => {
		await collections.subAgentTranscripts.createIndex(
			{ conversationId: 1, uuid: 1 },
			{ unique: true }
		);
		const gone = new ObjectId();
		for (let i = 0; i < 20; i += 1) await keep(gone, `u${i}`, 2 * DAY);
		const aggregate = vi.spyOn(collections.subAgentTranscripts, "aggregate");

		await sweepKnowledgeOrphans();

		const [pipeline] = aggregate.mock.calls[0] as [object[]];
		aggregate.mockRestore();
		await keep(gone, "again", 2 * DAY);
		await keep(gone, "and-again", 2 * DAY);
		const plan = JSON.stringify(
			await collections.subAgentTranscripts.aggregate(pipeline as never).explain("executionStats")
		);
		expect(plan).toContain("DISTINCT_SCAN");
		expect(plan.match(/"totalDocsExamined":\d+/g)).toEqual(['"totalDocsExamined":0']);
	});

	it("go once a day old, and those of a chat that is there stay", async () => {
		const live = new ObjectId();
		const gone = new ObjectId();
		await collections.conversations.insertOne({
			_id: live,
			title: "Chat",
			model: "m",
			rootMessageId: "r",
			messages: [],
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		await keep(live, "live-old", 3 * DAY);
		await keep(gone, "gone-old", 2 * DAY);
		await keep(gone, "gone-new", DAY / 2);

		const counts = await sweepKnowledgeOrphans();

		expect(counts.orphanSubAgentTranscripts).toBe(1);
		const left = await collections.subAgentTranscripts.find({}).toArray();
		expect(left.map((row) => row.uuid).sort()).toEqual(["gone-new", "live-old"]);
	});
});

describe("orphaned questions and approvals", () => {
	it("go once a day old, answered or not, and those of a chat that is there stay", async () => {
		const live = new ObjectId();
		const gone = new ObjectId();
		await collections.conversations.insertOne({
			_id: live,
			title: "Chat",
			model: "m",
			rootMessageId: "r",
			messages: [],
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		const row = (elicitationId: string, conversationId: ObjectId, age: number, status: string) => ({
			_id: new ObjectId(),
			elicitationId,
			conversationId,
			status,
			createdAt: new Date(Date.now() - age),
		});
		await collections.mcpElicitations.insertMany([
			row("live-old", live, 3 * DAY, "pending"),
			row("gone-open", gone, 2 * DAY, "pending"),
			row("gone-answered", gone, 2 * DAY, "resolved"),
			row("gone-new", gone, DAY / 2, "pending"),
		] as never);

		const counts = await sweepKnowledgeOrphans();

		expect(counts.orphanAsks).toBe(2);
		const left = await collections.mcpElicitations.find({}).toArray();
		expect(left.map((ask) => ask.elicitationId).sort()).toEqual(["gone-new", "live-old"]);
		await collections.mcpElicitations.deleteMany({});
	});
});

describe("the state of a reply that asked after its chat was deleted", () => {
	it("goes a day later, though it never ended", async () => {
		const conversationId = new ObjectId();
		const key = { conversationId, messageId: "m", producerId: "run" };
		await turnRunning(key);
		await deleteTurnRecords(conversationId);
		await turnAwaitingInput(key);

		const late = await collections.turnStates.findOne({ conversationId });
		expect(late?.status).toBe("awaiting_input");
		expect(late?.endedAt).toBeUndefined();

		expect((await sweepKnowledgeOrphans()).orphanTurnStates).toBe(0);
		const tomorrow = new Date(Date.now() + DAY + 60_000);
		expect((await sweepKnowledgeOrphans(tomorrow)).orphanTurnStates).toBe(1);
		expect(await collections.turnStates.countDocuments({ conversationId })).toBe(0);
	});
});
