/**
 * A parked turn whose approval was a helper's (ADR 0147). The answer is recorded on the paused run
 * by `resumeParkedToolCall`; the sweeper then carries the helpers on BEFORE the model is asked, so
 * their results are in the turn, and parks the turn again when one of them asks for something else.
 * `textGeneration` and `resumeSubAgents` are probes that record the order they are called in; the
 * conversation, the prompts, the parked row and the runs are real.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const seen = vi.hoisted(() => ({
	order: [] as string[],
	/** What the probe for `resumeSubAgents` does, per test. */
	onResume: undefined as undefined | (() => Promise<unknown[]>),
}));

vi.mock("#lib/server/textGeneration/index.ts", () => ({
	async *textGeneration() {
		seen.order.push("model");
	},
	async *resumeSubAgents() {
		seen.order.push("helpers");
		for (const update of (await seen.onResume?.()) ?? []) yield update;
	},
}));
vi.mock("#lib/server/models.ts", () => ({
	models: [{ id: "test/model", name: "test/model", parameters: {}, getEndpoint: async () => ({}) }],
}));

import { collections, ready } from "#lib/server/database.ts";
import { queueApprovalResume } from "./roundJoin";
import { sweepParkedCalls } from "./parkedSweeper";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";

const userId = new ObjectId();
const conversationId = new ObjectId();
const runId = "run-1";

beforeAll(async () => {
	await ready;
});

afterEach(async () => {
	seen.order.length = 0;
	seen.onResume = undefined;
	await collections.parkedCalls.deleteMany({ conversationId });
	await collections.turnStates.deleteMany({ conversationId });
	await collections.mcpElicitations.deleteMany({ conversationId });
	await collections.subAgentRuns.deleteMany({ conversationId });
	await collections.conversations.deleteMany({ _id: conversationId });
});

/** The turn is parked on the helper's card, and the person has just allowed it. */
async function seedAnsweredHelper() {
	await collections.conversations.insertOne({
		_id: conversationId,
		userId,
		model: "test/model",
		title: "helper approval",
		rootMessageId: "sys",
		messages: [
			{ id: "sys", from: "system", content: "", children: ["user-1"] },
			{ id: "user-1", from: "user", content: "go", ancestors: ["sys"], children: ["asst-1"] },
			{
				id: "asst-1",
				from: "assistant",
				content: "",
				ancestors: ["sys", "user-1"],
				children: [],
				updates: [],
			},
		],
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	const pending = {
		kind: "tool-approval" as const,
		tool: "srv:write",
		args: {},
		messageId: "asst-1",
		toolCallId: "call-1",
		toolUuid: "d1",
		queue: [],
		subAgent: { runId, kind: "delegate" as const, title: "A job" },
		userId,
	};
	await collections.mcpElicitations.insertOne({
		_id: new ObjectId(),
		elicitationId: "elic-1",
		conversationId,
		status: "resolved",
		request: { elicitationId: "elic-1", server: "srv:write", mode: "form", message: "m" },
		action: "accept",
		content: { scope: "once" },
		resolvedAt: new Date(),
		pending,
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	await collections.subAgentRuns.insertOne({
		_id: new ObjectId(),
		runId,
		conversationId,
		messageId: "asst-1",
		toolUuid: "d1",
		toolCallId: "call-1",
		tool: "delegate",
		params: { title: "A job", allowed: ["srv_write"] },
		status: "waiting",
		ask: { tool: "srv:write", args: {} },
		elicitationId: "elic-1",
		paused: {} as never,
		card: { title: "A job", model: "m", steps: [], stepIndex: [], fetched: [], blocked: [] },
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await queueApprovalResume({
		elicitationId: "elic-1",
		conversationId,
		pending,
	});
}

const storedUpdates = async () =>
	(await collections.conversations.findOne({ _id: conversationId }))?.messages.find(
		(m) => m.id === "asst-1"
	)?.updates ?? [];

describe("the sweeper and a helper's answered approval", () => {
	it("records the decision, carries the helper on, and only then asks the model", async () => {
		await seedAnsweredHelper();
		seen.onResume = async () => {
			// By now the decision is on the run: that is what the helper carries on from.
			expect((await collections.subAgentRuns.findOne({ runId }))?.decision).toEqual({
				allow: true,
			});
			await collections.subAgentRuns.updateOne({ runId }, { $set: { status: "done" } });
			return [
				{
					type: MessageUpdateType.Tool,
					subtype: MessageToolUpdateType.Error,
					uuid: "d1",
					message: "the helper's result stands in here",
				},
			];
		};

		await sweepParkedCalls();

		expect(seen.order).toEqual(["helpers", "model"]);
		expect((await collections.parkedCalls.findOne({ conversationId }))?.status).toBe("resumed");
		// What the helper produced is in the turn the model then reads.
		expect(JSON.stringify(await storedUpdates())).toContain("the helper's result stands in here");
		expect(
			(await collections.mcpElicitations.findOne({ elicitationId: "elic-1" }))?.consumedAt
		).toBeDefined();
	});

	it("does not ask the model when the helper asks again: the turn parks once more", async () => {
		await seedAnsweredHelper();
		seen.onResume = async () => {
			// The carried-on helper met another call to approve: a new run is waiting.
			await collections.subAgentRuns.updateOne({ runId }, { $set: { status: "done" } });
			const finished = await collections.subAgentRuns.findOne({ runId });
			await collections.subAgentRuns.insertOne({
				...(finished as NonNullable<typeof finished>),
				_id: new ObjectId(),
				runId: "run-2",
				status: "waiting",
			});
			return [];
		};

		await sweepParkedCalls();

		expect(seen.order).toEqual(["helpers"]);
		const state = await collections.turnStates.findOne({ conversationId });
		expect(state?.status).toBe("awaiting_input");
	});

	it("closes a helper that could not be carried on, so the model is not left waiting for its result", async () => {
		await seedAnsweredHelper();
		// The tools this turn offers do not include the helper any more: nothing picks the run up.
		seen.onResume = async () => [];

		await sweepParkedCalls();

		expect(seen.order).toEqual(["helpers", "model"]);
		expect((await collections.subAgentRuns.findOne({ runId }))?.status).toBe("abandoned");
		const updates = JSON.stringify(await storedUpdates());
		expect(updates).toContain('"uuid":"d1"');
		expect(updates).toContain("could not carry on");
	});

	it("leaves a turn with no helper waiting exactly as it was: the model runs, no helper pass", async () => {
		await seedAnsweredHelper();
		await collections.subAgentRuns.deleteMany({ conversationId });
		await collections.mcpElicitations.updateOne(
			{ elicitationId: "elic-1" },
			{ $unset: { "pending.subAgent": "" } }
		);

		await sweepParkedCalls();

		expect(seen.order).toEqual(["model"]);
	});
});
