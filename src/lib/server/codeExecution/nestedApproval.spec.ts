import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";
import type { MessageUpdate } from "#lib/types/MessageUpdate.ts";
import { isMessageElicitationRequestUpdate } from "#lib/utils/messageUpdates.ts";
import type { BuiltinToolContext } from "#lib/server/textGeneration/builtinTools/types.ts";

await ready;

const { askNestedApproval, DECLINED_REASON, NO_ANSWER_REASON } = await import("./nestedApproval");
const { submitElicitationAnswer } = await import("#lib/server/mcp/elicitation.ts");
const { sweepExpiredToolApprovals } = await import("#lib/server/generation/toolApprovalSweeper.ts");

function setup() {
	const conversationId = new ObjectId();
	const updates: MessageUpdate[] = [];
	const ctx = {
		uuid: "run-uuid",
		toolCallId: "tc",
		conversationId,
		messageId: "m1",
		elicitationSink: { conversationId, emit: (u: MessageUpdate) => updates.push(u) },
	} as unknown as BuiltinToolContext;
	const target = {
		toolUuid: "call-uuid",
		tool: "hf:do_thing",
		args: { a: 1 },
		mcp: { server: "hf", toolName: "do_thing" },
	};
	const idOf = async () => {
		for (let i = 0; i < 100; i++) {
			const card = updates.find(isMessageElicitationRequestUpdate);
			if (card) return card.request.elicitationId;
			await new Promise((r) => setTimeout(r, 5));
		}
		throw new Error("no card");
	};
	return { conversationId, updates, ctx, target, idOf };
}

describe("a code run's call that needs approval (ADR 0141, option b)", () => {
	it("shows the card naming the run's call, and the run goes on when it is allowed", async () => {
		const { conversationId, updates, ctx, target, idOf } = setup();
		const pending = askNestedApproval({
			ctx,
			executionId: "exec1",
			target,
			signal: new AbortController().signal,
			pollMs: 10,
		});
		const id = await idOf();
		const card = updates.find(isMessageElicitationRequestUpdate);
		expect(card?.toolUuid).toBe("call-uuid");
		expect(card?.request.message).toContain("Code the assistant is running");
		const stored = await collections.mcpElicitations.findOne({ elicitationId: id });
		expect(stored?.pending).toMatchObject({
			kind: "tool-approval",
			codeRun: { executionId: "exec1" },
		});

		const answered = await submitElicitationAnswer({
			elicitationId: id,
			conversationId,
			action: "accept",
			content: { scope: "once" },
		});
		// No turn is resumed: nothing is queued for the sweeper.
		expect(answered).toMatchObject({ ok: true, resume: false });
		expect(await collections.parkedCalls.countDocuments({ parkedCallId: id })).toBe(0);
		expect(await pending).toEqual({ allow: true });
		expect(updates.at(-1)).toMatchObject({
			elicitationId: id,
			action: "accept",
			resolution: "user",
		});
		expect(
			(await collections.mcpElicitations.findOne({ elicitationId: id }))?.consumedAt
		).toBeInstanceOf(Date);
	});

	it("is refused when declined, with the reason the script gets", async () => {
		const { conversationId, ctx, target, idOf } = setup();
		const pending = askNestedApproval({
			ctx,
			executionId: "e",
			target,
			signal: new AbortController().signal,
			pollMs: 10,
		});
		await submitElicitationAnswer({
			elicitationId: await idOf(),
			conversationId,
			action: "decline",
		});
		expect(await pending).toEqual({ allow: false, reason: DECLINED_REASON });
	});

	it("records 'for the conversation' like a direct call does", async () => {
		const { conversationId, ctx, target, idOf } = setup();
		await collections.conversations.insertOne({ _id: conversationId, approvedTools: [] } as never);
		const pending = askNestedApproval({
			ctx,
			executionId: "e",
			target,
			signal: new AbortController().signal,
			pollMs: 10,
		});
		await submitElicitationAnswer({
			elicitationId: await idOf(),
			conversationId,
			action: "accept",
			content: { scope: "conversation" },
		});
		expect(await pending).toEqual({ allow: true, forConversation: true });
		expect(
			(await collections.conversations.findOne({ _id: conversationId }))?.approvedTools
		).toContain("hf:do_thing");
	});

	it("ends at the wait limit: declined, the prompt closed, a late click cannot run anything", async () => {
		const { conversationId, updates, ctx, target, idOf } = setup();
		const result = await askNestedApproval({
			ctx,
			executionId: "e",
			target,
			signal: new AbortController().signal,
			timeoutMs: 60,
			pollMs: 10,
		});
		expect(result).toEqual({ allow: false, reason: NO_ANSWER_REASON });
		expect(updates.at(-1)).toMatchObject({ action: "decline", resolution: "expired" });
		const late = await submitElicitationAnswer({
			elicitationId: await idOf(),
			conversationId,
			action: "accept",
			content: { scope: "once" },
		});
		expect(late).toMatchObject({ ok: false, status: 409 });
	});

	it("is declined when the run ends first", async () => {
		const { ctx, target } = setup();
		const abort = new AbortController();
		const pending = askNestedApproval({
			ctx,
			executionId: "e",
			target,
			signal: abort.signal,
			pollMs: 10,
		});
		setTimeout(() => abort.abort(), 40);
		expect(await pending).toMatchObject({ allow: false });
	});

	it("is left alone by the deny-timeout sweep, which would queue a turn resume for it", async () => {
		const { conversationId, ctx, target, idOf } = setup();
		// A long poll: the card's past expiry below must be seen by the sweep, not by the waiting
		// call's own poll, which would close the card first (a race under load). The abort ends it.
		const stop = new AbortController();
		const pending = askNestedApproval({
			ctx,
			executionId: "e",
			target,
			signal: stop.signal,
			pollMs: 60_000,
		});
		const id = await idOf();
		await collections.mcpElicitations.updateOne(
			{ elicitationId: id },
			{ $set: { expiresAt: new Date(Date.now() - 1000) } }
		);
		await sweepExpiredToolApprovals();
		expect((await collections.mcpElicitations.findOne({ elicitationId: id }))?.status).toBe(
			"pending"
		);
		expect(await collections.parkedCalls.countDocuments({ parkedCallId: id })).toBe(0);
		await submitElicitationAnswer({ elicitationId: id, conversationId, action: "decline" }).catch(
			() => undefined
		);
		stop.abort();
		await pending;
	});
});
