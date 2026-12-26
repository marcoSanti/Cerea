/**
 * A chat owns the sessions it started: what deleting or archiving it does to them, and "keep as its
 * own session". Through the `/api/v3` routes, against fake computers over a real WebSocket and real
 * Mongo.
 */
import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OpError } from "#lib/types/machineProtocol.ts";

const flags = vi.hoisted(() => ({ access: true }));
vi.mock("#lib/server/codeEnabled.ts", async (original) => ({
	...(await original<typeof import("#lib/server/codeEnabled.ts")>()),
	codeAgentsEnabled: () => true,
	codeAgentsAllowedFor: async () => flags.access,
}));
vi.mock("#lib/server/auth.ts", async (original) => ({
	...(await original<typeof import("#lib/server/auth.ts")>()),
	loginEnabled: true,
}));
vi.mock("#lib/server/gatewaySession.ts", async (original) => ({
	...(await original<typeof import("#lib/server/gatewaySession.ts")>()),
	gatewaySessionCheck: async () => undefined,
}));

const database = await import("#lib/server/database.ts");
const { ready } = database;
const db = () => database.collections;
const { cleanupTestData } = await import("#lib/server/api/__tests__/testHelpers.ts");
const { call, conversationOf, twoUsers } = await import("./apiHarness.ts");
const { fakeComputers, fakeSession } = await import("./fakeComputers.ts");
const { writeOwnerKey } = await import("#lib/server/identity/personKey.ts");
const { isMachineOnline } = await import("#lib/server/code/machines.ts");
const { kickSessionRemovals, runSessionRemovals, withoutQueued, MAX_TRIES } =
	await import("#lib/server/code/sessionRemovals.ts");
const { rememberChat } = await import("#lib/server/code/chatWake.ts");
const { forgetEarlierSession } = await import("#lib/server/code/reusedSessionId.ts");
const { runErasure } = await import("#lib/server/identity/erasure.ts");
const one = await import("../../../../../routes/api/v3/conversations/[id]/+server.ts");
const many = await import("../../../../../routes/api/v3/conversations/+server.ts");
const projects = await import("../../../../../routes/api/v3/projects/[id]/+server.ts");
const links = await import("../../../../../routes/api/v3/agents/conversations/+server.ts");
const startedRoute = await import("../../../../../routes/api/v3/agents/started/+server.ts");

type User = Awaited<ReturnType<typeof twoUsers>>["owner"];
type Computers = Awaited<ReturnType<typeof fakeComputers>>;
type Machine = Awaited<ReturnType<Computers["machine"]>>["m"];

let computers: Computers;
let owner: User;

beforeAll(async () => {
	await ready;
	computers = await fakeComputers();
});
afterAll(async () => {
	await computers.stop();
});
beforeEach(async () => {
	flags.access = true;
	({ owner } = await twoUsers());
	await db().sessions.updateMany({ userId: owner.user._id }, { $set: { authTime: new Date() } });
});
afterEach(async () => {
	vi.restoreAllMocks();
	await db().agentSessionRemovals.deleteMany({});
	await kickSessionRemovals();
	await computers.closeMachines();
	for (const name of [
		"agentSessionChats",
		"agentSessionRemovals",
		"codeAudit",
		"codeDevices",
		"codeMessageOrigins",
		"projects",
	] as const) {
		await db()[name].deleteMany({});
	}
	await cleanupTestData();
});

const chat = async (extra: object = {}) =>
	conversationOf(owner, { userId: await writeOwnerKey(owner.user._id), ...extra });
const chatExists = async (id: ObjectId) =>
	(await db().conversations.countDocuments({ _id: id })) === 1;

/** The row a chat's `agent_start` (or, with `started: false`, `agent_send`) writes. */
async function prompted(deviceId: string, sessionId: string, id: ObjectId, started = true) {
	await rememberChat(await writeOwnerKey(owner.user._id), {
		deviceId,
		sessionId,
		conversationId: id,
		started,
		workspaceId: "ws1",
		title: "Stored",
		machine: "Fake",
		workspace: "repo",
	});
}

const computer = () => computers.machine(owner);
const ids = (m: Machine) => m.model.sessions.map((s) => s.id).sort();
const deletes = (m: Machine) =>
	m.opLog
		.filter((o) => o.op === "session.delete")
		.map((o) => (o.args as { sessionId: string }).sessionId);
const queue = () => db().agentSessionRemovals.find({}).toArray();
const spawnedBy = (sessionId: string) => ({ spawnedBy: { sessionId, title: "t" } });
const later = (days: number) => () => new Date(Date.now() + days * 86_400_000);

async function deleteChat(id: ObjectId, agents?: "delete" | "keep") {
	const res = await call(one.DELETE, owner, {
		params: { id: String(id) },
		query: agents ? `agents=${agents}` : "",
	});
	// The route does not wait for the computer; the test does.
	await kickSessionRemovals();
	return res;
}

async function waitOffline(deviceId: string) {
	await vi.waitFor(() => expect(isMachineOnline(deviceId)).toBe(false));
}

const listedLinks = async (query = "") =>
	(await call(links.GET, owner, { query })).body.links ??
	(await call(links.GET, owner, { query })).body.items;

/** A chat that started the computer's session, which started another. */
async function owning() {
	const c = await computer();
	c.m.model.sessions.push(fakeSession("child", spawnedBy(c.sessionId)), fakeSession("mine"));
	const id = await chat();
	await prompted(c.deviceId, c.sessionId, id);
	return { ...c, id };
}

describe("how long a link lasts", () => {
	it("is as long as the chat for an owned one, and 30 days from a prompt for another", async () => {
		const { deviceId, sessionId } = await computer();
		const id = await chat();
		const read = (session: string) => db().agentSessionChats.findOne({ sessionId: session });
		await prompted(deviceId, sessionId, id);
		await prompted(deviceId, sessionId, await chat(), false);
		expect(await read(sessionId)).not.toHaveProperty("expiresAt");
		expect((await read(sessionId))?.startedIn).toEqual(id);

		await prompted(deviceId, "other", id, false);
		const first = (await read("other"))?.expiresAt?.getTime() ?? 0;
		expect(first).toBeGreaterThan(Date.now() + 29 * 86_400_000);
		await new Promise((resolve) => setTimeout(resolve, 5));
		await prompted(deviceId, "other", id, false);
		expect((await read("other"))?.expiresAt?.getTime()).toBeGreaterThan(first);
	});
});

describe("deleting a chat", () => {
	it("deletes what it owns, what those started first, and nothing else", async () => {
		const { m, deviceId, sessionId, id } = await owning();
		m.model.sessions.push(fakeSession("others"), fakeSession("messaged"));
		await prompted(deviceId, "others", await chat());
		await prompted(deviceId, "messaged", id, false);

		expect((await deleteChat(id, "delete")).status).toBe(204);

		expect(await chatExists(id)).toBe(false);
		expect(deletes(m)).toEqual(["child", sessionId]);
		expect(ids(m)).toEqual(["messaged", "mine", "others"]);
		expect(await queue()).toEqual([]);
		const audit = await db().codeAudit.find({ action: "agent.delete" }).toArray();
		expect(audit.map((a) => [a.sessionId, a.outcome]).sort()).toEqual([
			["child", "ok"],
			[sessionId, "ok"],
		]);
	});

	it.each([[undefined], ["keep" as const]])(
		"keeps the sessions as their own with agents=%s",
		async (agents) => {
			const { m, sessionId, id } = await owning();
			expect((await deleteChat(id, agents)).status).toBe(204);
			expect(await chatExists(id)).toBe(false);
			expect(deletes(m)).toEqual([]);
			expect(await queue()).toEqual([]);
			const row = await db().agentSessionChats.findOne({ sessionId });
			expect(row?.startedIn).toBeNull();
			expect(row?.expiresAt).toBeInstanceOf(Date);
		}
	);

	it("keeps them for a user who no longer has coding agents", async () => {
		const { m, id } = await owning();
		flags.access = false;
		expect((await deleteChat(id, "delete")).status).toBe(204);
		expect(deletes(m)).toEqual([]);
		expect(await queue()).toEqual([]);
	});

	it("needs a recent sign-in only when there are sessions to delete", async () => {
		const { id } = await owning();
		await db().sessions.updateMany(
			{ userId: owner.user._id },
			{ $set: { authTime: new Date(Date.now() - 30 * 86_400_000) } }
		);
		expect((await deleteChat(id, "delete")).body.code).toBe("reauth_required");
		expect(await chatExists(id)).toBe(true);
		expect(await queue()).toEqual([]);
		expect((await deleteChat(await chat(), "delete")).status).toBe(204);
	});

	it("is not deleted when the queue cannot be written", async () => {
		const { m, sessionId, id } = await owning();
		vi.spyOn(db().agentSessionRemovals, "insertOne").mockRejectedValueOnce(new Error("down"));
		expect((await deleteChat(id, "delete")).status).toBe(500);
		expect(await chatExists(id)).toBe(true);
		expect(await queue()).toEqual([]);
		expect(deletes(m)).toEqual([]);
		expect((await db().agentSessionChats.findOne({ sessionId }))?.startedIn).toEqual(id);
	});

	it("does the same for all chats at once", async () => {
		const { m, deviceId, sessionId } = await owning();
		m.model.sessions.push(fakeSession("second"));
		await prompted(deviceId, "second", await chat({ archivedAt: new Date() }));
		const res = await call(many.DELETE, owner, { query: "confirm=delete-all&agents=delete" });
		expect(res.status, JSON.stringify(res.body)).toBe(200);
		await kickSessionRemovals();
		expect(deletes(m).sort()).toEqual(["child", "second", sessionId].sort());
		expect(ids(m)).toEqual(["mine"]);
	});

	it.each([
		["", ["child"]],
		["keepConversations=true&", []],
	])("in a project (%s) deletes what goes with it", async (keep, _) => {
		const { m, deviceId, sessionId } = await computer();
		const projectId = new ObjectId();
		const now = new Date();
		await db().projects.insertOne({
			_id: projectId,
			userId: await writeOwnerKey(owner.user._id),
			name: "P",
			instructions: "",
			knowledgeBaseIds: [],
			indexPastChats: false,
			retrievalLimit: 5,
			createdAt: now,
			updatedAt: now,
		} as never);
		await prompted(deviceId, sessionId, await chat({ projectId }));
		const res = await call(projects.DELETE, owner, {
			params: { id: String(projectId) },
			query: `${keep}agents=delete`,
		});
		expect(res.status, JSON.stringify(res.body)).toBe(204);
		await kickSessionRemovals();
		expect(deletes(m)).toEqual(keep ? [] : [sessionId]);
	});
});

describe("the queue", () => {
	it("waits for an offline computer, hides the session, and runs when it is back", async () => {
		const { m, deviceId, sessionId, reconnect, id } = await owning();
		m.close();
		await waitOffline(deviceId);
		expect((await deleteChat(id, "delete")).status).toBe(204);
		await runSessionRemovals(later(400));
		expect((await queue()).map((r) => [r.sessionId, r.attempts, r.waited])).toEqual([
			[sessionId, 0, true],
		]);
		const listed = [fakeSession(sessionId), fakeSession("child", spawnedBy(sessionId))];
		expect(await withoutQueued(deviceId, [...listed, fakeSession("mine")] as never)).toEqual([
			expect.objectContaining({ id: "mine" }),
		]);

		const back = await reconnect((next) => next.model.sessions.push(...(listed as never[])));
		await vi.waitFor(async () => expect(await queue()).toEqual([]), { timeout: 5000 });
		expect(deletes(back)).toEqual(["child", sessionId]);
	});

	it("leaves a session made under the id while the computer was away", async () => {
		const { m, deviceId, sessionId, reconnect, id } = await owning();
		m.close();
		await waitOffline(deviceId);
		await deleteChat(id, "delete");
		const back = await reconnect((next) =>
			next.model.sessions.push(
				fakeSession(sessionId, {
					createdAt: new Date(Date.now() + 60_000).toISOString(),
				}) as never
			)
		);
		await vi.waitFor(async () => expect(await queue()).toEqual([]), { timeout: 5000 });
		expect(deletes(back)).toEqual([]);
	});

	it("is dropped when the id is given to a new session", async () => {
		const { m, deviceId, sessionId, id } = await owning();
		m.close();
		await waitOffline(deviceId);
		await deleteChat(id, "delete");
		await forgetEarlierSession(await writeOwnerKey(owner.user._id), deviceId, sessionId);
		expect(await queue()).toEqual([]);
	});

	it("tries a failed delete again, later each time", async () => {
		const { m, sessionId, id } = await owning();
		m.onOp("session.delete", () => {
			throw new OpError("backend", "busy");
		});
		await deleteChat(id, "delete");
		const [row] = await queue();
		expect(row.attempts).toBe(1);
		expect(row.nextTryAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
		await runSessionRemovals();
		expect((await queue())[0].attempts).toBe(1);

		m.onOp<{ sessionId: string }>("session.delete", ({ sessionId: gone }) => {
			m.model.sessions = m.model.sessions.filter((s) => s.id !== gone);
			return { confirmed: true };
		});
		await runSessionRemovals(later(1));
		expect(await queue()).toEqual([]);
		expect(ids(m)).toEqual(["mine"]);
		expect(deletes(m)).toContain(sessionId);
	});

	it.each([
		["backend" as const, MAX_TRIES],
		["unsupported" as const, 1],
	])("gives up on %s after %i tries, and the session shows again", async (code, tries) => {
		const { m, deviceId, sessionId, id } = await owning();
		m.onOp("session.delete", () => {
			throw new OpError(code, "no");
		});
		await deleteChat(id, "delete");
		for (let day = 1; day < MAX_TRIES; day++) await runSessionRemovals(later(day));
		expect(await queue()).toEqual([]);
		expect(deletes(m).filter((s) => s === "child")).toHaveLength(tries);
		const row = await db().agentSessionChats.findOne({ sessionId });
		expect(row?.startedIn).toBeNull();
		expect(row?.expiresAt).toBeInstanceOf(Date);
		expect(await withoutQueued(deviceId, m.model.sessions as never)).toHaveLength(3);
	});

	it("goes with its computer, and with the account", async () => {
		const { m, deviceId, id } = await owning();
		m.close();
		await waitOffline(deviceId);
		await deleteChat(id, "delete");
		await db().codeDevices.updateMany({}, { $set: { status: "revoked" } });
		const { dropDeviceRemovals } = await import("#lib/server/code/sessionRemovals.ts");
		await dropDeviceRemovals(deviceId);
		expect(await queue()).toEqual([]);

		const gatewayUserId = `gw-${new ObjectId()}`;
		await db().users.updateOne({ _id: owner.user._id }, { $set: { gatewayUserId } });
		await db().agentSessionRemovals.insertOne({
			_id: new ObjectId(),
			userId: await writeOwnerKey(owner.user._id),
			deviceId,
			sessionId: "left",
			title: "t",
			conversationId: id,
			queuedAt: new Date(),
			attempts: 0,
			nextTryAt: new Date(),
		});
		await runErasure(`erasure-${new ObjectId()}`, gatewayUserId, []);
		expect(await queue()).toEqual([]);
	});
});

describe("keep as its own session", () => {
	const detach = (computerId: string, agentId: string) =>
		call(links.DELETE, owner, {
			query: new URLSearchParams({ computerId, agentId }).toString(),
		});
	const row = (sessionId: string) => db().agentSessionChats.findOne({ sessionId });

	it("works offline, for good: a later prompt does not take it back", async () => {
		const { m, deviceId, sessionId, id } = await owning();
		m.close();
		await waitOffline(deviceId);
		expect((await detach(deviceId, sessionId)).status).toBe(204);
		expect((await detach(deviceId, sessionId)).status).toBe(404);
		await prompted(deviceId, sessionId, id, false);
		expect(await row(sessionId)).toMatchObject({ startedIn: null, detached: true });
		expect((await row(sessionId))?.expiresAt).toBeUndefined();
		expect((await deleteChat(id, "delete")).status).toBe(204);
		expect(await queue()).toEqual([]);
	});

	it("detaches one that belongs to the chat through another, that one alone", async () => {
		const { m, deviceId, sessionId, id } = await owning();
		expect((await detach(deviceId, "child")).status).toBe(204);
		expect((await detach(deviceId, "mine")).status).toBe(404);
		await deleteChat(id, "delete");
		expect(deletes(m)).toEqual([sessionId]);
		expect(ids(m)).toEqual(["child", "mine"]);
	});
});

describe("an archived chat's sessions", () => {
	it("are told apart only when asked for", async () => {
		const { deviceId, sessionId, id } = await owning();
		await db().conversations.updateOne({ _id: id }, { $set: { archivedAt: new Date() } });
		expect(await listedLinks()).toEqual([]);
		expect(await listedLinks("includeArchived=true")).toEqual([
			{ computerId: deviceId, agentId: sessionId, conversationId: String(id), archived: true },
		]);
		const res = await call(startedRoute.GET, owner, { query: "all=true" });
		expect(res.body.items.map((i: { agentId: string }) => i.agentId).sort()).toEqual(
			["child", sessionId].sort()
		);
	});
});
