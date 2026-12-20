/**
 * A connectors-only machine (`hello.machine.mode === "connectors"`) arrives `paired` at its first
 * hello with no Confirm, and the server holds it to connectors: the mode is the client's own
 * claim, so no path that starts or drives a coding agent may treat `status === "paired"` as enough.
 * Driven against a fake machine over a real WebSocket and real Mongo.
 */
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { WebSocketServer } from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const observed = vi.hoisted(() => vi.fn());
vi.mock("#lib/server/push/watch.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/server/push/watch.ts")>()),
	observeMachineEvent: observed,
}));

const database = await import("#lib/server/database.ts");
const { ready } = database;
// `collections` is filled in once `ready` resolves, so it is read through the module each time.
const db = () => database.collections;
const { createTestUser, cleanupTestData } =
	await import("#lib/server/api/__tests__/testHelpers.ts");
type TestUser = Awaited<ReturnType<typeof createTestUser>>;
const { acceptMachineConnection, MachineLink } = await import("#lib/server/code/machines.ts");
const { handleMachineCall } = await import("#lib/server/code/machineCalls.ts");
const { handleConnectorCall } = await import("#lib/server/code/machineConnectors.ts");
const { handleCoordCall } = await import("#lib/server/code/machineCoord.ts");
const { checkOwnedTarget } = await import("#lib/server/code/agentSessions.ts");
const { getPairedDevice, getAgentDevice } = await import("#lib/server/codeDevices.ts");
const { mintAppPairing } = await import("#lib/server/code/appPairing.ts");
const { AGENT_DEVICE_FILTER } = await import("#lib/server/code/deviceMode.ts");
const { FakeMachine } = await import("../../../../tests/fake-machine");

let httpServer: Server;
let wss: WebSocketServer;
let port: number;
let user: TestUser;
let principal: Parameters<typeof acceptMachineConnection>[2];
const open: Array<InstanceType<typeof FakeMachine>> = [];

beforeAll(async () => {
	await ready;
	wss = new WebSocketServer({ noServer: true });
	httpServer = createServer();
	httpServer.on("upgrade", (req, socket, head) => {
		wss.handleUpgrade(req, socket, head, (ws) => {
			acceptMachineConnection(ws, req, principal, "test-token");
		});
	});
	await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
	const address = httpServer.address();
	port = typeof address === "object" && address ? address.port : 0;
}, 30_000);

afterAll(async () => {
	wss.close();
	await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

beforeEach(async () => {
	observed.mockClear();
	user = await createTestUser();
	principal = {
		userId: user.user._id,
		sub: user.user.hfUserId,
		iss: "http://fake-issuer.invalid",
		exp: Math.floor(Date.now() / 1000) + 3600,
		machineId: randomUUID(),
		machineName: "fake machine",
	};
});

afterEach(async () => {
	for (const m of open.splice(0)) m.close();
	await cleanupTestData();
});

const url = () => `ws://127.0.0.1:${port}/api/v2/code/machine`;
const CONNECTORS = { mode: "connectors", capabilities: { mcp: true } };
const connectors = () => {
	const m = new FakeMachine(url(), {}, { backends: [], machine: CONNECTORS, mcp: { servers: [] } });
	open.push(m);
	return m;
};
const agent = () => {
	const m = new FakeMachine(url(), {}, {});
	open.push(m);
	return m;
};
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const rowOf = (deviceId: string) => db().codeDevices.findOne({ _id: new ObjectId(deviceId) });

const ask = {
	kind: "permission.asked" as const,
	request: {
		id: "perm-1",
		sessionId: "s1",
		tool: "bash",
		title: "run",
		patterns: ["ls"],
		metadata: {},
		always: [],
	},
};

describe("pairing at the first hello", () => {
	it("a new connectors machine arrives paired, with pairedAt, with no Confirm", async () => {
		const { deviceId, status } = await connectors().hello();
		expect(status).toBe("paired");
		const row = await rowOf(deviceId);
		expect(row?.status).toBe("paired");
		expect(row?.pairedAt).toBeInstanceOf(Date);
		expect(row?.machine?.mode).toBe("connectors");
	});

	it("uses up a stale desktop-app expectation, and does not need one", async () => {
		await mintAppPairing(user.user._id, principal.machineId);
		expect(await db().codeAppPairings.countDocuments({})).toBe(1);
		const { status } = await connectors().hello();
		expect(status).toBe("paired");
		expect(await db().codeAppPairings.countDocuments({})).toBe(0);
	});

	it("a new coding-agent machine stays pending, even with an app expectation on record", async () => {
		await mintAppPairing(user.user._id, principal.machineId);
		const { deviceId, status } = await agent().hello();
		expect(status).toBe("pending");
		const row = await rowOf(deviceId);
		expect(row?.status).toBe("pending");
		expect(row?.pairedAt).toBeUndefined();
	});

	it("a pending connectors row (from before) is paired at its next hello", async () => {
		const first = connectors();
		const { deviceId } = await first.hello();
		first.close();
		await settle();
		// The state an older Cerea left: connectors machine, waiting.
		await db().codeDevices.updateOne(
			{ _id: new ObjectId(deviceId) },
			{ $set: { status: "pending" }, $unset: { pairedAt: "" } }
		);
		const again = connectors();
		const hello = await again.hello();
		expect(hello.deviceId).toBe(deviceId);
		expect(hello.status).toBe("paired");
		const row = await rowOf(deviceId);
		expect(row?.status).toBe("paired");
		expect(row?.pairedAt).toBeInstanceOf(Date);
		// The in-memory connection carries it too: the server may drive it for mcp.*.
		await expect(new MachineLink(deviceId).mcpList()).resolves.toBeDefined();
	});

	it("a pending row is never promoted by a hello that says agent mode", async () => {
		const first = connectors();
		const { deviceId } = await first.hello();
		first.close();
		await settle();
		await db().codeDevices.updateOne(
			{ _id: new ObjectId(deviceId) },
			{ $set: { status: "pending" }, $unset: { pairedAt: "" } }
		);
		const asAgent = agent();
		const hello = await asAgent.hello();
		expect(hello.deviceId).toBe(deviceId);
		expect(hello.status).toBe("pending");
		const row = await rowOf(deviceId);
		expect(row?.status).toBe("pending");
		expect(row?.pairedAt).toBeUndefined();
	});

	it("a pending agent row is not promoted by an agent hello either", async () => {
		const first = agent();
		const { deviceId } = await first.hello();
		first.close();
		await settle();
		const again = agent();
		expect((await again.hello()).status).toBe("pending");
		expect((await rowOf(deviceId))?.status).toBe("pending");
	});
});

describe("an auto-paired connectors machine that later says agent", () => {
	it("goes back to pending, and every agent op is refused until the Confirm", async () => {
		const first = connectors();
		const { deviceId, status } = await first.hello();
		expect(status).toBe("paired");
		first.close();
		await settle();

		const agents = agent();
		const hello = await agents.hello();
		expect(hello.deviceId).toBe(deviceId);
		expect(hello.status).toBe("pending");
		const row = await rowOf(deviceId);
		expect(row?.status).toBe("pending");
		expect(row?.pairedAt).toBeUndefined();

		await expect(new MachineLink(deviceId).workspaceList()).rejects.toThrow(/not confirmed/);
		agents.pushEvent("s1", ask);
		await settle(150);
		expect(observed).not.toHaveBeenCalled();
		const refused = await checkOwnedTarget(user.user._id, { deviceId });
		expect(refused.ok).toBe(false);
		await expect(getPairedDevice(user.locals, deviceId)).rejects.toMatchObject({ status: 409 });
	});
});

describe("a connectors machine is held to connectors", () => {
	it("the server sends it mcp.* and nothing of a coding agent, though it is paired", async () => {
		const m = connectors();
		const { deviceId, status } = await m.hello();
		expect(status).toBe("paired");
		const link = new MachineLink(deviceId);
		await expect(link.mcpList()).resolves.toBeDefined();
		for (const call of [
			() => link.workspaceList(),
			() => link.sessionList({}),
			() => link.filesList({ workspaceId: "w", path: "" }),
			() => link.gitStatus({ workspaceId: "w" }),
			() => link.terminalList({ workspaceId: "w" }),
		] as Array<() => Promise<unknown>>) {
			await expect(call()).rejects.toMatchObject({ code: "forbidden" });
		}
		// Nothing reached the machine.
		expect(m.opLog.filter((o) => !o.op.startsWith("mcp."))).toEqual([]);
	});

	it("a claim of connectors mode is held even when the stored row has no machine block", async () => {
		const m = connectors();
		const { deviceId } = await m.hello();
		await db().codeDevices.updateOne({ _id: new ObjectId(deviceId) }, { $unset: { machine: "" } });
		// The live connection's own mode still gates the link.
		await expect(new MachineLink(deviceId).workspaceList()).rejects.toMatchObject({
			code: "forbidden",
		});
	});

	it("its events start no reviewer run, token or push", async () => {
		const m = connectors();
		await m.hello();
		m.pushEvent("s1", ask);
		await settle(150);
		expect(observed).not.toHaveBeenCalled();
	});

	it("it can make no machine call: schedules, connectors and relayed coordination answer forbidden", async () => {
		const m = connectors();
		const { deviceId } = await m.hello();
		for (const [handler, op] of [
			[handleMachineCall, "schedule.list"],
			[handleMachineCall, "schedule.context"],
			[handleConnectorCall, "connector.list"],
			[handleCoordCall, "coord.list"],
			[handleCoordCall, "coord.spawn"],
		] as const) {
			const res = await handler(deviceId, {
				type: "call",
				id: randomUUID(),
				op,
				sessionId: "s1",
				args: {},
			} as never);
			expect(res.ok, op).toBe(false);
			expect(res.ok === false && res.error.code, op).toBe("forbidden");
		}
	});

	it("is no target of a session, a schedule, a profile or a relayed request", async () => {
		const m = connectors();
		const { deviceId } = await m.hello();
		const target = await checkOwnedTarget(user.user._id, { deviceId });
		expect(target.ok).toBe(false);
		// The stored mode keeps it out of every list that picks computers for agents.
		const listed = await db()
			.codeDevices.find({ userId: user.user._id, status: "paired", ...AGENT_DEVICE_FILTER })
			.toArray();
		expect(listed).toEqual([]);
		// A paired agent machine is listed by the same filter.
		const other = agent();
		const { deviceId: agentId } = await other.hello();
		await db().codeDevices.updateOne(
			{ _id: new ObjectId(agentId) },
			{ $set: { status: "paired" } }
		);
		const listed2 = await db()
			.codeDevices.find({ userId: user.user._id, status: "paired", ...AGENT_DEVICE_FILTER })
			.toArray();
		expect(listed2.map((d) => d._id.toHexString())).toEqual([agentId]);
		const ok = await checkOwnedTarget(user.user._id, { deviceId: agentId });
		expect(ok.ok).toBe(true);
	});

	it("the browser's agent routes 404 it, paired or not", async () => {
		const m = connectors();
		const { deviceId } = await m.hello();
		await expect(getPairedDevice(user.locals, deviceId)).rejects.toMatchObject({ status: 404 });
		await expect(getAgentDevice(user.locals, deviceId)).rejects.toMatchObject({ status: 404 });
	});
});
