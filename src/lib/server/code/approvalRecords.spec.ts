/**
 * The commands a user allowed (ADR 0156): written only for their own accepted answer, deleted with
 * the session, merged and erased with the account.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { RequestEvent } from "@sveltejs/kit";
import { collections, ready } from "#lib/server/database.ts";
import { USER_KEYED_COLLECTIONS } from "#lib/server/identity/userKeyedCollections.ts";
import type { PendingPermission } from "#lib/types/machineProtocol.ts";
import { deleteSessionApprovals, recordApproval, sessionApprovals } from "./approvalRecords";
import { forgetEarlierSession } from "./reusedSessionId";
import { deleteCodeSession } from "./deleteSession";
import { replyPermission, type AskContext } from "./panel/approvals";
import type { MachineLink } from "./machines";

const user = new ObjectId();
const where = { userId: user, deviceId: "d1", sessionId: "s1", requestId: "p1" };
const rows = () => collections.codeApprovals.find({ userId: user }).toArray();

beforeAll(async () => {
	await ready;
}, 60_000);
beforeEach(async () => {
	await collections.codeApprovals.deleteMany({});
});
afterEach(() => vi.restoreAllMocks());

function pending(over: { sessionId?: string; metadata?: Record<string, unknown> } = {}) {
	const sessionId = over.sessionId ?? "s1";
	return {
		sessionId,
		request: {
			id: "p1",
			sessionId,
			tool: "bash",
			title: "t",
			patterns: [],
			always: [],
			class: "command" as const,
			metadata: { command: "make  deploy", ...over.metadata },
		},
	} as unknown as PendingPermission;
}

function context(
	opts: {
		list?: () => Promise<{ permissions: PendingPermission[]; questions: [] }>;
		alreadyResolved?: boolean;
		fails?: boolean;
	} = {}
) {
	const list = vi.fn(
		opts.list ?? (async () => ({ permissions: [pending()], questions: [] as [] }))
	);
	const reply = vi.fn(async () => {
		if (opts.fails) throw new Error("no");
		return opts.alreadyResolved ? { alreadyResolved: true } : {};
	});
	const ctx: AskContext = {
		deviceId: "d1",
		event: { locals: { user: { _id: user } } } as unknown as RequestEvent,
		link: { permissionsPending: list, permissionReply: reply } as unknown as MachineLink,
	};
	return { ctx, list, reply };
}

const answer = (ctx: AskContext, decision: "once" | "always" | "reject", ticket?: string) =>
	replyPermission(ctx, {
		sessionId: "s1",
		requestId: "p1",
		decision,
		...(ticket ? { ticket } : {}),
	});

describe("an allowed command", () => {
	it.each(["once", "always"] as const)("is recorded on %s", async (decision) => {
		const c = context();
		await answer(c.ctx, decision);
		expect(await rows()).toMatchObject([
			{ deviceId: "d1", sessionId: "s1", requestId: "p1", command: "make deploy", decision },
		]);
	});

	it("is not on reject, and the list is not read", async () => {
		const c = context();
		await answer(c.ctx, "reject");
		expect(c.list).not.toHaveBeenCalled();
		expect(await rows()).toEqual([]);
	});

	it("is not when the ask was already answered, or the reply failed", async () => {
		await answer(context({ alreadyResolved: true }).ctx, "once");
		await expect(answer(context({ fails: true }).ctx, "once")).rejects.toThrow();
		expect(await rows()).toEqual([]);
	});

	it.each([
		["a relay ask", () => pending({ metadata: { relay: {} } })],
		["a secret file", () => pending({ metadata: { command: "cat .env" } })],
		["another session's ask of the same id", () => pending({ sessionId: "s2" })],
	])("is not for %s", async (_what, row) => {
		const c = context({ list: async () => ({ permissions: [row()], questions: [] }) });
		await answer(c.ctx, "once");
		expect(c.reply).toHaveBeenCalled();
		expect(await rows()).toEqual([]);
	});

	it("is not for an answer that carries a relay ticket", async () => {
		const c = context();
		await answer(c.ctx, "once", "hash");
		expect(c.list).not.toHaveBeenCalled();
		expect(await rows()).toEqual([]);
	});

	it("a failing pending read does not fail the answer", async () => {
		const c = context({
			list: async () => {
				throw new Error("offline");
			},
		});
		await expect(answer(c.ctx, "once")).resolves.toEqual({ ok: true });
		expect(await rows()).toEqual([]);
	});

	it("a slow pending read holds the answer for half a second at most", async () => {
		const c = context({ list: () => new Promise(() => undefined) });
		const started = Date.now();
		await expect(answer(c.ctx, "once")).resolves.toEqual({ ok: true });
		expect(Date.now() - started).toBeLessThan(1500);
		expect(c.reply).toHaveBeenCalled();
	});

	it("a slow or failing write does not fail the answer", async () => {
		vi.spyOn(collections.codeApprovals, "updateOne").mockReturnValueOnce(
			new Promise(() => undefined) as never
		);
		const started = Date.now();
		await expect(answer(context().ctx, "once")).resolves.toEqual({ ok: true });
		expect(Date.now() - started).toBeLessThan(1500);
		vi.spyOn(collections.codeApprovals, "updateOne").mockRejectedValueOnce(new Error("down"));
		await expect(answer(context().ctx, "once")).resolves.toEqual({ ok: true });
	});
});

describe("the records' life", () => {
	const seed = () => recordApproval(where, "make", "once");

	it("has a unique index and a 90 day expiry", async () => {
		const indexes = await collections.codeApprovals.indexes();
		expect(
			indexes.find((i) => i.key.requestId === 1 && i.key.userId === 1 && i.unique)
		).toBeDefined();
		expect(indexes.find((i) => i.key.at === 1)?.expireAfterSeconds).toBe(90 * 24 * 60 * 60);
	});

	it("is read by session, and deleted with it", async () => {
		await seed();
		await recordApproval({ ...where, sessionId: "s2" }, "other", "once");
		expect((await sessionApprovals(user, "d1", ["s1"])).map((r) => r.command)).toEqual(["make"]);
		await deleteSessionApprovals(user, "d1", "s1");
		expect((await rows()).map((r) => r.sessionId)).toEqual(["s2"]);
	});

	it("goes when the session is deleted", async () => {
		await seed();
		const link = { sessionDelete: async () => ({ confirmed: true }) } as unknown as MachineLink;
		const _id = new ObjectId();
		await collections.codeApprovals.updateMany({}, { $set: { deviceId: _id.toHexString() } });
		await deleteCodeSession(link, { _id, userId: user, backends: [] }, "s1");
		expect(await rows()).toEqual([]);
	});

	it("goes when a new session takes the id", async () => {
		await seed();
		await forgetEarlierSession(user, "d1", "s1");
		expect(await rows()).toEqual([]);
	});

	it("is merged and erased with the account", async () => {
		await seed();
		const entry = USER_KEYED_COLLECTIONS.find((c) => c.name === "codeApprovals");
		const target = new ObjectId();
		await entry?.merge(user, target);
		expect(await collections.codeApprovals.countDocuments({ userId: target })).toBe(1);
		await entry?.erase(target, { conversationIds: [] });
		expect(await collections.codeApprovals.countDocuments({ userId: target })).toBe(0);
	});
});
