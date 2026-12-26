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
import { printOf } from "#lib/server/review/approvals.ts";
import type { MachineLink } from "./machines";

const user = new ObjectId();
const where = { userId: user, deviceId: "d1", sessionId: "s1", rootId: "s1", requestId: "p1" };
const print = (command: string) =>
	printOf(command, { workspaceId: "w1" }) as NonNullable<ReturnType<typeof printOf>>;
const rows = () => collections.codeApprovals.find({ userId: user }).toArray();

beforeAll(async () => {
	await ready;
}, 60_000);
beforeEach(async () => {
	await collections.codeApprovals.deleteMany({});
});
afterEach(() => vi.restoreAllMocks());

function pending(
	over: {
		sessionId?: string;
		rootId?: string;
		workspaceId?: string;
		metadata?: Record<string, unknown>;
	} = {}
) {
	const sessionId = over.sessionId ?? "s1";
	return {
		sessionId,
		workspaceId: over.workspaceId ?? "w1",
		...(over.rootId !== undefined ? { rootId: over.rootId } : {}),
		request: {
			id: "p1",
			sessionId,
			tool: "bash",
			title: "t",
			patterns: [],
			always: [],
			class: "command" as const,
			metadata: { command: "make  deploy v1.2.0", ...over.metadata },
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
		const [row] = await rows();
		expect(row).toMatchObject({
			deviceId: "d1",
			sessionId: "s1",
			rootId: "s1",
			requestId: "p1",
			...print("make  deploy v1.2.0"),
			decision,
		});
		expect(JSON.stringify(row)).not.toContain("deploy");
	});

	it("records the working directory with it", async () => {
		const row = pending({ metadata: { workdir: "/w" } });
		await answer(
			context({ list: async () => ({ permissions: [row], questions: [] }) }).ctx,
			"once"
		);
		expect((await rows())[0].exact).toBe(
			printOf("make  deploy v1.2.0", { workspaceId: "w1", cwd: "/w" })?.exact
		);
	});

	it("is not without the workspace of the asking session", async () => {
		const row = pending({ workspaceId: "" });
		const c = context({ list: async () => ({ permissions: [row], questions: [] }) });
		await answer(c.ctx, "once");
		expect(c.reply).toHaveBeenCalled();
		expect(await rows()).toEqual([]);
	});

	it.each([
		["the machine's word", "top", undefined, "top"],
		["the session the card was answered on", undefined, "kid", "s1"],
		["the card's session when the machine names the asking one", "kid", "kid", "s1"],
		["the card's session when the machine's is empty", "", "kid", "s1"],
	])("takes a sub-agent's root from %s", async (_n, rootId, child, expected) => {
		const row = pending({ sessionId: child ?? "s1", ...(rootId !== undefined ? { rootId } : {}) });
		const c = context({ list: async () => ({ permissions: [row], questions: [] }) });
		(c.ctx.link as unknown as { sessionGet: unknown }).sessionGet = async () => ({
			session: { id: "kid", parentId: "s1" },
		});
		await replyPermission(c.ctx, {
			sessionId: "s1",
			...(child ? { childSessionId: child } : {}),
			requestId: "p1",
			decision: "once",
		});
		expect((await rows())[0].rootId).toBe(expected);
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
	const seed = () => recordApproval(where, print("make"), "once");

	it("has a unique index and a 90 day expiry", async () => {
		const indexes = await collections.codeApprovals.indexes();
		expect(
			indexes.find((i) => i.key.requestId === 1 && i.key.userId === 1 && i.unique)
		).toBeDefined();
		expect(indexes.find((i) => i.key.at === 1)?.expireAfterSeconds).toBe(90 * 24 * 60 * 60);
	});

	it("is read by session, and deleted with it", async () => {
		await seed();
		await recordApproval({ ...where, sessionId: "s2", rootId: "s2" }, print("other"), "once");
		expect((await sessionApprovals(user, "d1", ["s1"])).map((r) => r.exact)).toEqual([
			print("make").exact,
		]);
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

	it.each([
		["deleted", () => deleteSessionApprovals(user, "d1", "s1")],
		["reused", () => forgetEarlierSession(user, "d1", "s1")],
	])("a sub-agent's record goes when its root's id is %s", async (_n, drop) => {
		await recordApproval({ ...where, sessionId: "kid", requestId: "p2" }, print("make"), "once");
		await recordApproval({ ...where, sessionId: "s2", rootId: "s2" }, print("make"), "once");
		await drop();
		expect((await rows()).map((r) => r.sessionId)).toEqual(["s2"]);
	});

	it.each([["s1"], ["kid"]])(
		"a write that lands after %s was deleted is undone",
		async (deleted) => {
			const real = collections.codeApprovals.updateOne.bind(collections.codeApprovals);
			let release = () => {};
			const gate = new Promise<void>((r) => (release = r));
			let landed: Promise<unknown> = Promise.resolve();
			vi.spyOn(collections.codeApprovals, "updateOne").mockImplementationOnce(
				((...args: Parameters<typeof real>) => (landed = gate.then(() => real(...args)))) as never
			);
			await recordApproval({ ...where, sessionId: "kid" }, print("make"), "once", 10);
			await deleteSessionApprovals(user, "d1", deleted);
			release();
			await landed;
			await new Promise((r) => setTimeout(r, 100));
			await vi.waitFor(async () => expect(await rows()).toEqual([]));
		}
	);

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
