/**
 * The run tool endpoint for coding agents (ADR 0166 step 4): the token, the connectors-only grant,
 * the shared limits and audit row, and the old `connector.call` path beside it. Real database, the
 * real resolver and the real endpoint; only the MCP traffic to the connector is faked.
 */
import { ObjectId } from "mongodb";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { seal } from "#lib/server/mcp/secretBox.ts";
import { handleMachineCall } from "#lib/server/code/machineCalls.ts";
import { MAX_CALLS_PER_MINUTE, MAX_RESULT_CHARS, resetConnectorRate } from "./machineConnectors";
import { setSessionConnectorKeys, setUserList } from "./sessionConnectors";
import { parseRunToolName, runToolName } from "./agentRunTools";
import { runIdOf, RUN_TOKEN_TTL_MS } from "#lib/server/runTools/runToken.ts";
import { fallback, POST } from "../../../routes/api/v2/runs/[id]/mcp/+server";
import type { CallFrame, CallResFrame, ToolsTokenResult } from "#lib/types/machineProtocol.ts";

const fake = vi.hoisted(() => ({ call: vi.fn(), list: vi.fn() }));

vi.mock("#lib/server/codeEnabled.ts", async (original) => ({
	...(await original<typeof import("#lib/server/codeEnabled.ts")>()),
	codeAgentsEnabled: () => true,
}));
vi.mock("#lib/server/mcp/httpClient.ts", async (original) => ({
	...(await original<typeof import("#lib/server/mcp/httpClient.ts")>()),
	callMcpTool: fake.call,
}));
vi.mock("#lib/server/mcp/tools.ts", async (original) => ({
	...(await original<typeof import("#lib/server/mcp/tools.ts")>()),
	listMcpServerTools: fake.list,
}));

const owner = new ObjectId();
const deviceId = new ObjectId();
const otherDeviceId = new ObjectId();
const dev = deviceId.toString();
const ROOT = "ses_root";
const SUB = "ses_sub";
let tracker = "";

beforeAll(async () => {
	await ready;
}, 30000);

async function addConnector(name: string): Promise<string> {
	const _id = new ObjectId();
	await collections.mcpConnectors.insertOne({
		_id,
		userId: owner,
		scope: "user",
		name,
		url: `https://${name.toLowerCase()}.test/mcp`,
		auth: "token",
		tokenSealed: seal("tok-secret"),
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	return `connector:${_id}`;
}

const device = (_id: ObjectId, capabilities: Record<string, boolean>) => ({
	_id,
	userId: owner,
	machineId: `m-${_id}`,
	status: "paired",
	name: "studio",
	machine: { capabilities },
	createdAt: new Date(),
	updatedAt: new Date(),
});

beforeEach(async () => {
	resetConnectorRate();
	fake.call.mockReset();
	fake.list.mockReset();
	fake.list.mockResolvedValue([
		{ name: "find", description: "find issues", inputSchema: { type: "object" } },
	]);
	fake.call.mockResolvedValue({ text: "3 issues", isError: false });
	await Promise.all([
		collections.mcpConnectors.deleteMany({ userId: owner }),
		collections.codeSessionConnectors.deleteMany({ userId: owner }),
		collections.codeDevices.deleteMany({ _id: { $in: [deviceId, otherDeviceId] } }),
		collections.codeRunTokens.deleteMany({ userId: owner }),
		collections.codeAudit.deleteMany({ userId: owner }),
	]);
	await collections.codeDevices.insertMany([
		device(deviceId, { runTools: true }),
		device(otherDeviceId, { runTools: true }),
	] as never);
	tracker = await addConnector("Tracker");
	await setUserList(owner, { keys: [tracker] });
});

function frame(op: string, args: Record<string, unknown>, session = ROOT): CallFrame {
	return {
		type: "call",
		id: "c1",
		op,
		sessionId: session,
		rootSessionId: ROOT,
		caller: { workspaceId: "w", permissionMode: "ask", coordination: [] },
		args,
	};
}

async function mint(session = ROOT, on = dev): Promise<ToolsTokenResult> {
	const res = await handleMachineCall(on, frame("tools.token", { sessionId: session }, session));
	expect(res.ok, JSON.stringify(res)).toBe(true);
	return (res as Extract<CallResFrame, { ok: true }>).result as ToolsTokenResult;
}

interface Rpc {
	result?: {
		content?: { type: string; text: string }[];
		isError?: boolean;
		tools?: { name: string }[];
		serverInfo?: unknown;
		_meta?: Record<string, unknown>;
	};
	error?: { code: number; message: string };
}

async function post(
	runId: string,
	token: string | null,
	method: string,
	params?: unknown
): Promise<{ status: number; body: Rpc }> {
	const request = new Request(`http://cerea.test/api/v2/runs/${runId}/mcp`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const res = await POST({ request, params: { id: runId } } as never);
	return { status: res.status, body: (await res.json()) as Rpc };
}

const callOn = (t: ToolsTokenResult, name: string, args: Record<string, unknown> = {}) =>
	post(t.runId, t.token, "tools/call", { name, arguments: args });
const textOf = (b: Rpc) => b.result?.content?.map((c) => c.text).join("") ?? "";

describe("the run token", () => {
	it("is stored hashed, bound to the session, with a ten-minute life", async () => {
		const t = await mint(SUB);
		expect(t.expiresInSeconds).toBe(RUN_TOKEN_TTL_MS / 1000);
		expect(t.runId).toBe(runIdOf(dev, SUB));
		const row = await collections.codeRunTokens.findOne({ userId: owner });
		expect(row).toMatchObject({ deviceId: dev, sessionId: SUB, rootSessionId: ROOT });
		expect(JSON.stringify(row)).not.toContain(t.token);
	});

	it("is given only to a machine that announced runTools, for its own session", async () => {
		await collections.codeDevices.updateOne(
			{ _id: deviceId },
			{ $set: { "machine.capabilities": {} } }
		);
		const old = await handleMachineCall(dev, frame("tools.token", { sessionId: ROOT }));
		expect(old).toMatchObject({ ok: false, error: { code: "unsupported" } });
		const other = await handleMachineCall(
			otherDeviceId.toString(),
			frame("tools.token", { sessionId: SUB })
		);
		expect(other).toMatchObject({ ok: false, error: { code: "invalid" } });
	});
});

describe("the endpoint's auth", () => {
	it("serves initialize and tools/list with a live token", async () => {
		const t = await mint();
		const init = await post(t.runId, t.token, "initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "t", version: "1" },
		});
		expect(init.status).toBe(200);
		expect(init.body.result?.serverInfo).toBeTruthy();
		const listed = await post(t.runId, t.token, "tools/list");
		expect(listed.body.result?.tools?.map((x) => x.name)).toEqual([runToolName(tracker, "find")]);
	});

	it("refuses a missing, wrong or expired token, and one in the URL", async () => {
		const t = await mint();
		expect((await post(t.runId, null, "tools/list")).status).toBe(401);
		expect((await post(t.runId, "nope", "tools/list")).status).toBe(401);
		expect((await post(`${t.runId}?token=${t.token}`, null, "tools/list")).status).toBe(401);
		expect((await post(t.runId, t.token, "tools/list")).status).toBe(200);
		await collections.codeRunTokens.updateMany(
			{ userId: owner },
			{ $set: { expireAt: new Date(Date.now() - 1) } }
		);
		expect((await post(t.runId, t.token, "tools/list")).status).toBe(401);
	});

	it("refuses a token for another session or another device", async () => {
		const mine = await mint(ROOT);
		const session = await mint(SUB);
		const machine = await mint(ROOT, otherDeviceId.toString());
		expect((await post(session.runId, mine.token, "tools/list")).status).toBe(401);
		expect((await post(machine.runId, mine.token, "tools/list")).status).toBe(401);
	});

	it("refuses a token once its machine is no longer paired", async () => {
		const t = await mint();
		await collections.codeDevices.updateOne({ _id: deviceId }, { $set: { status: "revoked" } });
		expect((await callOn(t, runToolName(tracker, "find"))).status).toBe(401);
		expect(fake.call).not.toHaveBeenCalled();
	});

	it("is revoked when the session's or the user's opt-in changes", async () => {
		const sub = await mint(SUB);
		await setSessionConnectorKeys(owner, dev, ROOT, []);
		expect((await post(sub.runId, sub.token, "tools/list")).status).toBe(401);
		const again = await mint(SUB);
		expect((await post(again.runId, again.token, "tools/list")).body.result?.tools).toEqual([]);
		await setUserList(owner, { keys: [] });
		expect((await post(again.runId, again.token, "tools/list")).status).toBe(401);
	});

	it("answers only POST", async () => {
		const res = await fallback({} as never);
		expect(res.status).toBe(405);
	});
});

describe("the grant", () => {
	it("refuses a tool that is not one of the session's connectors'", async () => {
		const t = await mint();
		const other = await addConnector("Other");
		for (const name of ["web_search", "bash", runToolName(other, "find"), "local:notes/read"]) {
			const res = await callOn(t, name);
			expect(res.body.result?.isError, name).toBe(true);
			expect(res.body.result?._meta?.["cerea/kind"], name).toBe("refused");
		}
		expect(fake.call).not.toHaveBeenCalled();
		const unlisted = await callOn(t, runToolName(tracker, "drop_table"));
		expect(textOf(unlisted.body)).toContain("has no tool called drop_table");
		expect(fake.call).not.toHaveBeenCalled();
	});

	it("writes names both ways", () => {
		for (const id of ["connector:abc", "base:a/b", "base:100%2F"]) {
			expect(parseRunToolName(runToolName(id, "x/y"))).toEqual({ connector: id, tool: "x/y" });
		}
	});
});

describe("limits and audit", () => {
	it("counts both paths against the machine's 60 a minute", async () => {
		const t = await mint();
		for (let i = 0; i < MAX_CALLS_PER_MINUTE - 1; i++) {
			await handleMachineCall(dev, frame("connector.call", { connector: tracker, tool: "find" }));
		}
		expect((await callOn(t, runToolName(tracker, "find"))).body.result?.isError).toBeFalsy();
		const over = await callOn(t, runToolName(tracker, "find"));
		expect(over.body.result?._meta?.["cerea/kind"]).toBe("limit");
		expect(textOf(over.body)).toContain(`${MAX_CALLS_PER_MINUTE} a minute`);
	}, 30_000);

	it("keeps the 80 s bound", async () => {
		const t = await mint();
		await callOn(t, runToolName(tracker, "find"));
		expect(fake.call.mock.calls[0][3]).toMatchObject({ timeoutMs: 80_000 });
	});

	it("writes one audit row per call, without arguments or result", async () => {
		const t = await mint(SUB);
		await callOn(t, runToolName(tracker, "find"), { q: "very private" });
		const rows = await collections.codeAudit.find({ userId: owner }).toArray();
		expect(rows).toHaveLength(1);
		expect(String(rows[0].deviceId)).toBe(dev);
		expect(rows[0]).toMatchObject({
			action: "connector.call",
			sessionId: SUB,
			origin: "agent",
			outcome: "ok",
			name: "Tracker: find",
		});
		expect(JSON.stringify(rows)).not.toContain("very private");
		expect(JSON.stringify(rows)).not.toContain("3 issues");
	});
});

describe("the old path and the new give the same text", () => {
	const answers: [string, unknown][] = [
		["plain text", { text: "3 issues", isError: false }],
		["a tool error", { text: "no such project", isError: true }],
		["an empty result", { text: "", isError: false }],
		["non-text content", { text: "see", content: [{ type: "image", data: "x" }] }],
		["structured only", { text: "", structured: { n: 1 } }],
		["over the cap", { text: "é".repeat(MAX_RESULT_CHARS + 5) }],
		["asks for input", { text: "", inputRequired: {} }],
	];
	for (const [name, answer] of answers) {
		it(name, async () => {
			fake.call.mockResolvedValue(answer);
			const old = await handleMachineCall(
				dev,
				frame("connector.call", { connector: tracker, tool: "find", arguments: {} })
			);
			const result = (old as Extract<CallResFrame, { ok: true }>).result as {
				text: string;
				isError: boolean;
			};
			const t = await mint();
			const fresh = await callOn(t, runToolName(tracker, "find"));
			expect(textOf(fresh.body)).toBe(result.text);
			expect(fresh.body.result?.isError ?? false).toBe(result.isError);
		});
	}

	it("says a refusal and an outage in the same words", async () => {
		fake.call.mockRejectedValue(new Error("connect ECONNREFUSED"));
		const old = await handleMachineCall(
			dev,
			frame("connector.call", { connector: tracker, tool: "find" })
		);
		const t = await mint();
		const fresh = await callOn(t, runToolName(tracker, "find"));
		expect(old).toMatchObject({ ok: false, error: { message: textOf(fresh.body) } });
		expect(fresh.body.result?._meta?.["cerea/kind"]).toBe("unavailable");
	});
});
