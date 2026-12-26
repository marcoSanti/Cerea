/**
 * `GET /api/v3/agents/started`: which sessions the question before deleting chats names, against
 * fake computers over a real WebSocket and real Mongo.
 */
import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
const { recordSessionCreated } = await import("#lib/server/code/messageOrigins.ts");
const { recordCodeAuditRow } = await import("#lib/server/code/audit.ts");
const { isMachineOnline } = await import("#lib/server/code/machines.ts");
const route = await import("../../../../../routes/api/v3/agents/started/+server.ts");

type User = Awaited<ReturnType<typeof twoUsers>>["owner"];
type Computers = Awaited<ReturnType<typeof fakeComputers>>;
type Item = Record<string, string>;

let computers: Computers;
let owner: User;
let stranger: User;

beforeAll(async () => {
	await ready;
	computers = await fakeComputers();
});
afterAll(async () => {
	await computers.stop();
});
beforeEach(async () => {
	flags.access = true;
	({ owner, stranger } = await twoUsers());
	for (const user of [owner, stranger]) {
		await db().sessions.updateMany({ userId: user.user._id }, { $set: { authTime: new Date() } });
	}
});
afterEach(async () => {
	await computers.closeMachines();
	for (const name of [
		"agentSessionChats",
		"codeAudit",
		"codeDevices",
		"codeMessageOrigins",
	] as const) {
		await db()[name].deleteMany({});
	}
	await cleanupTestData();
});

const chat = async (user: User, extra: object = {}) =>
	conversationOf(user, { userId: await writeOwnerKey(user.user._id), ...extra });

async function row(
	deviceId: string,
	sessionId: string,
	startedIn: ObjectId | null,
	over: object = {}
) {
	await db().agentSessionChats.insertOne({
		_id: new ObjectId(),
		userId: await writeOwnerKey(owner.user._id),
		deviceId,
		sessionId,
		conversationId: startedIn ?? new ObjectId(),
		startedIn,
		title: "Stored title",
		machine: "Fake",
		workspaceId: "ws1",
		workspace: "repo",
		createdAt: new Date(),
		updatedAt: new Date(),
		...over,
	});
}

async function ask(query: Record<string, string>, as: User = owner) {
	return call(route.GET, as, { query: new URLSearchParams(query).toString() });
}
async function started(...ids: ObjectId[]): Promise<Item[]> {
	const res = await ask({ conversationIds: ids.join(",") });
	expect(res.status, JSON.stringify(res.body)).toBe(200);
	return res.body.items;
}
const agentIds = (items: Item[]) => items.map((item) => item.agentId).sort();

const computer = () => computers.machine(owner);
const listings = (m: Awaited<ReturnType<typeof computer>>["m"]) =>
	m.opLog.filter((sent) => sent.op === "session.list").length;

describe("who gets through", () => {
	it("needs coding agents, and exactly one of the three questions", async () => {
		const id = String(await chat(owner));
		for (const query of [
			{},
			{ conversationIds: id, projectIds: id },
			{ conversationIds: "nope" },
			{ conversationIds: id, all: "true" },
			{ conversationIds: Array.from({ length: 101 }, () => id).join(",") },
		]) {
			const res = await ask(query as Record<string, string>);
			expect([res.status, res.body.code], JSON.stringify(query)).toEqual([400, "invalid_request"]);
		}
		expect((await ask({ conversationIds: Array(100).fill(id).join(",") })).status).toBe(200);
		flags.access = false;
		expect((await ask({ conversationIds: id })).status).toBe(404);
	});
});

describe("the sessions", () => {
	it("are none, without asking a computer, when a chat started none", async () => {
		const { m } = await computer();
		expect(await started(await chat(owner))).toEqual([]);
		expect(listings(m)).toBe(0);
	});

	it("are those of the chat's records, as the computer lists them now", async () => {
		const { m, deviceId, sessionId } = await computer();
		m.model.workspaces = [
			{ id: "ws1", name: "project", path: "/p", createdAt: "2026-01-01", isGitRepo: false },
		];
		m.model.sessions[0].status = "busy";
		const id = await chat(owner);
		await row(deviceId, sessionId, id);
		expect(await started(id)).toEqual([
			{
				computerId: deviceId,
				computer: "Fake",
				agentId: sessionId,
				title: `Session ${sessionId}`,
				workspace: "project",
				conversationId: String(id),
				state: "running",
				computerOffline: false,
				usedByAnotherConversation: false,
			},
		]);
	});

	it("count an archived chat's", async () => {
		const { deviceId, sessionId } = await computer();
		const id = await chat(owner, { archivedAt: new Date() });
		await row(deviceId, sessionId, id);
		expect(agentIds(await started(id))).toEqual([sessionId]);
	});

	it("leave out one the user kept as its own", async () => {
		const { deviceId, sessionId } = await computer();
		const id = await chat(owner);
		await row(deviceId, sessionId, null, { detached: true, conversationId: id });
		expect(await started(id)).toEqual([]);
	});

	it("ignore a chat that is not the caller's", async () => {
		const { deviceId, sessionId } = await computer();
		const theirs = await chat(stranger);
		await row(deviceId, sessionId, theirs);
		expect(await started(theirs)).toEqual([]);
		const res = await ask({ conversationIds: String(theirs) }, stranger);
		expect(res.body.items).toEqual([]);
	});

	it("leave out one gone from a whole listing, and keep it with a partial one", async () => {
		const { m, deviceId } = await computer();
		const id = await chat(owner);
		await row(deviceId, "gone", id);
		expect(await started(id)).toEqual([]);
		m.onOp("session.list", () => ({ sessions: [], complete: false }));
		const [item] = await started(id);
		expect(item).toMatchObject({ agentId: "gone", title: "Stored title", workspace: "repo" });
		expect(item.state).toBeUndefined();
		expect(item.computerOffline).toBe(false);
	});

	it("say so of a computer that is offline or does not list", async () => {
		const { m, deviceId, sessionId } = await computer();
		const id = await chat(owner);
		await row(deviceId, sessionId, id);
		m.onOp("session.list", () => {
			throw new Error("no");
		});
		expect((await started(id))[0].computerOffline).toBe(true);
		m.close();
		await vi.waitFor(() => expect(isMachineOnline(deviceId)).toBe(false));
		expect(await started(id)).toEqual([
			expect.objectContaining({ title: "Stored title", computerOffline: true }),
		]);
	});

	it("stop waiting for a computer that does not answer", { timeout: 20_000 }, async () => {
		const { m, deviceId, sessionId } = await computer();
		const id = await chat(owner);
		await row(deviceId, sessionId, id);
		m.onOp("session.list", () => new Promise(() => {}));
		const before = Date.now();
		expect((await started(id))[0].computerOffline).toBe(true);
		expect(Date.now() - before).toBeLessThan(12_000);
	});

	it("leave out those of a removed computer", async () => {
		const { deviceId, sessionId } = await computer();
		const id = await chat(owner);
		await row(deviceId, sessionId, id);
		await db().codeDevices.updateMany({}, { $set: { status: "revoked" } });
		expect(await started(id)).toEqual([]);
	});

	it("add what they started, but not subagents or what another chat started", async () => {
		const { m, deviceId, sessionId } = await computer();
		const spawnedBy = (id: string) => ({ spawnedBy: { sessionId: id, title: "t" } });
		m.model.sessions.push(
			fakeSession("child", spawnedBy(sessionId)),
			fakeSession("grandchild", spawnedBy("child")),
			fakeSession("sub", { parentId: sessionId }),
			fakeSession("other", spawnedBy(sessionId)),
			fakeSession("others-child", spawnedBy("other")),
			fakeSession("users-own")
		);
		const id = await chat(owner);
		await row(deviceId, sessionId, id);
		await row(deviceId, "other", await chat(owner));
		expect(agentIds(await started(id))).toEqual(["child", "grandchild", sessionId].sort());
	});

	it("say when a chat that stays has also sent to one", async () => {
		const { deviceId, sessionId } = await computer();
		const id = await chat(owner);
		const other = await chat(owner);
		await row(deviceId, sessionId, id, { conversationId: other });
		expect((await started(id))[0].usedByAnotherConversation).toBe(true);
		// Both are being deleted.
		expect((await started(id, other))[0].usedByAnotherConversation).toBe(false);
		// The other one is gone.
		await db().conversations.deleteOne({ _id: other });
		expect((await started(id))[0].usedByAnotherConversation).toBe(false);
	});

	it("say what the audit says another chat sent to, since it was created", async () => {
		const { deviceId, sessionId } = await computer();
		const id = await chat(owner);
		const other = await chat(owner);
		await row(deviceId, sessionId, id);
		const sent = (outcome: string) =>
			recordCodeAuditRow(owner.user._id, {
				action: "agent.send",
				deviceId,
				sessionId,
				conversationId: String(other),
				outcome,
			});
		await sent("failed:prompt");
		expect((await started(id))[0].usedByAnotherConversation).toBe(false);
		await sent("ok");
		expect((await started(id))[0].usedByAnotherConversation).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 5));
		await recordSessionCreated({ userId: owner.user._id, deviceId, sessionId });
		expect((await started(id))[0].usedByAnotherConversation).toBe(false);
	});

	it("of several projects counts a chat of any of them as one that goes", async () => {
		const { deviceId, sessionId } = await computer();
		const [first, second] = [new ObjectId(), new ObjectId()];
		const inFirst = await chat(owner, { projectId: first });
		const inSecond = await chat(owner, { projectId: second });
		await row(deviceId, sessionId, inFirst, { conversationId: inSecond });
		const one = await ask({ projectIds: String(first) });
		expect(one.body.items[0].usedByAnotherConversation).toBe(true);
		const both = await ask({ projectIds: `${first},${second}` });
		expect(both.body.items).toHaveLength(1);
		expect(both.body.items[0]).toMatchObject({
			projectId: String(first),
			usedByAnotherConversation: false,
		});
	});

	it("of a project are those of the caller's chats in it", async () => {
		const { m, deviceId, sessionId } = await computer();
		m.model.sessions.push(fakeSession("outside"));
		const projectId = new ObjectId();
		const inside = await chat(owner, { projectId });
		await row(deviceId, sessionId, inside, { conversationId: await chat(owner, { projectId }) });
		await row(deviceId, "outside", await chat(owner));
		await chat(stranger, { projectId });
		const res = await ask({ projectIds: String(projectId) });
		expect(res.body.items).toHaveLength(1);
		expect(res.body.items[0]).toMatchObject({ agentId: sessionId });
		expect(res.body.items[0].usedByAnotherConversation).toBe(false);
	});
});
