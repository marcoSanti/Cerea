/** "Continue in background" over HTTP (ADR 0143): who may move a working sub-agent. */
import { ObjectId } from "mongodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { cleanupTestData, createTestUser } from "#lib/server/api/__tests__/testHelpers.ts";
import { testRequest } from "#lib/server/__tests__/testRequest.ts";
import {
	registerLiveSubAgent,
	unregisterLiveSubAgent,
	type HandoffAnswer,
	type LiveSubAgent,
} from "#lib/server/backgroundTasks/liveSubAgents.ts";
import { POST } from "./[uuid]/background/+server";

type Person = Awaited<ReturnType<typeof createTestUser>>;
let owner: Person;
let stranger: Person;
let conversationId: ObjectId;

beforeAll(async () => {
	await ready;
});

beforeEach(async () => {
	await cleanupTestData();
	owner = await createTestUser();
	stranger = await createTestUser();
	conversationId = new ObjectId();
	await collections.conversations.insertOne({
		_id: conversationId,
		userId: owner.user._id,
		title: "Chat",
		model: "m",
		rootMessageId: "r",
		messages: [],
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
});

const call = (who: Person, uuid: string, chat = conversationId) =>
	testRequest(POST, {
		method: "POST",
		path: `/api/v2/conversations/${chat}/subagents/${uuid}/background`,
		params: { id: chat.toString(), uuid },
		locals: who.locals,
	});

function live(uuid: string, answer: HandoffAnswer = { ok: true }) {
	const handoff = vi.fn(async () => answer);
	const agent: LiveSubAgent = {
		uuid,
		userId: owner.user._id.toString(),
		conversationId: conversationId.toString(),
		handoff,
	};
	registerLiveSubAgent(agent);
	return { agent, handoff };
}

describe("POST /subagents/:uuid/background", () => {
	it("moves the owner's working sub-agent", async () => {
		const { agent, handoff } = live("card-a");
		const res = await call(owner, "card-a");
		expect(res.status).toBe(200);
		expect(handoff).toHaveBeenCalledTimes(1);
		unregisterLiveSubAgent("card-a", agent);
	});

	it("is not found for another user, and does not touch the sub-agent", async () => {
		const { agent, handoff } = live("card-b");
		expect((await call(stranger, "card-b")).status).toBe(404);
		expect(handoff).not.toHaveBeenCalled();
		unregisterLiveSubAgent("card-b", agent);
	});

	it("is not found for a sub-agent that is not working", async () => {
		expect((await call(owner, "card-none")).status).toBe(404);
	});

	it("answers 409 at the running limit", async () => {
		const { agent } = live("card-c", { ok: false, reason: "limit", message: "too many" });
		const res = await call(owner, "card-c");
		expect(res.status).toBe(409);
		unregisterLiveSubAgent("card-c", agent);
	});
});
