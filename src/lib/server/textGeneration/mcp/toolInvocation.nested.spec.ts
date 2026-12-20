import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { parseToolArguments } from "./toolArgs";
import { createToolBlocker } from "./toolBlocker";
import type { ExecuteToolCallsParams } from "./toolInvocation";
import type {
	BuiltinTool,
	BuiltinToolContext,
	NestedApprovalDecision,
	NestedApprovalTarget,
	NestedTools,
} from "../builtinTools/types";
import type { BridgeCallOutcome } from "#lib/server/codeExecution/toolBridge.ts";
import type { McpToolTextResponse } from "#lib/server/mcp/httpClient.ts";

const mcpMock = vi.hoisted(() => ({ callMcpTool: vi.fn() }));
vi.mock("#lib/server/mcp/httpClient.ts", () => ({
	callMcpTool: mcpMock.callMcpTool,
	getMcpToolTimeoutMs: () => 1_000,
}));
vi.mock("#lib/server/mcp/clientPool.ts", () => ({ getClient: vi.fn(async () => ({})) }));
vi.mock("#lib/server/mcp/apps/snapshot.ts", () => ({
	appSnapshotFor: vi.fn(async () => undefined),
}));
vi.mock("../../logger", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { executeToolCalls } = await import("./toolInvocation");

const SERVERS = [{ name: "hf", url: "https://example.test/mcp" }];
const MAPPING = {
	do_thing: { fnName: "do_thing", server: "hf", tool: "do_thing" },
	read_thing: {
		fnName: "read_thing",
		server: "hf",
		tool: "read_thing",
		annotations: { readOnlyHint: true },
	},
};
const DEFINITIONS = [
	{
		type: "function" as const,
		function: { name: "do_thing", description: "does", parameters: {} },
	},
	{ type: "function" as const, function: { name: "read_thing", description: "reads" } },
	{ type: "function" as const, function: { name: "execute_code" } },
	{ type: "function" as const, function: { name: "agent_start" } },
	{ type: "function" as const, function: { name: "ask_user_question" } },
	{ type: "function" as const, function: { name: "host" } },
];
const toPrimitive = (v: unknown) =>
	typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined;

const mcp = (o: Partial<McpToolTextResponse>): McpToolTextResponse => ({
	text: "",
	isError: false,
	...o,
});

/** Runs a host builtin standing in for `execute_code`: `script` gets the turn's nested tools. */
async function runHost(
	script: (nested: NestedTools, ctx: BuiltinToolContext) => Promise<unknown>,
	extra: Partial<ExecuteToolCallsParams> = {}
) {
	let captured: unknown;
	const host: BuiltinTool = {
		name: "host",
		definition: DEFINITIONS[5],
		async execute(_args, ctx) {
			if (!ctx.nestedTools) return { error: "no nested tools" };
			captured = await script(ctx.nestedTools, ctx);
			return { resultText: "done" };
		},
	};
	const parked: BuiltinTool = {
		name: "ask_user_question",
		definition: DEFINITIONS[4],
		mayPark: true,
		execute: async () => ({ awaitingInput: true }),
	};
	const others = ["execute_code", "agent_start"].map<BuiltinTool>((name) => ({
		name,
		definition: { type: "function", function: { name } },
		execute: async () => ({ resultText: "ran" }),
	}));
	const updates: Array<Record<string, unknown>> = [];
	for await (const event of executeToolCalls({
		calls: [{ id: "c0", name: "host", arguments: "{}" }],
		mapping: MAPPING,
		servers: SERVERS,
		parseArgs: parseToolArguments,
		toPrimitive,
		processToolOutput: (text) => ({ annotated: text, sources: [] }),
		builtinTools: [host, parked, ...others],
		toolDefinitions: DEFINITIONS,
		...extra,
	})) {
		if (event.type === "update") updates.push(event.update as never);
	}
	return { result: captured, updates };
}

const call = (n: NestedTools, name: string, ask: ReturnType<typeof vi.fn>, args = {}) =>
	n.call(name, args, {
		parentUuid: "parent",
		ask: ask as unknown as (t: NestedApprovalTarget) => Promise<NestedApprovalDecision>,
	});

const allowAll = () => vi.fn(async () => ({ allow: true }) as NestedApprovalDecision);

beforeEach(() => {
	mcpMock.callMcpTool.mockReset();
	mcpMock.callMcpTool.mockResolvedValue(mcp({ text: "ok", structured: { n: 1 } }));
});

describe("code mode: the tools a run may call", () => {
	it("lists this turn's tools, without execute_code, agent sessions or a tool that parks the turn", async () => {
		const { result } = await runHost(async (n) => n.list().map((t) => t.name));
		expect(result).toEqual(["do_thing", "read_thing", "host"]);
	});

	it("refuses a tool the turn does not offer to code, and nothing is dispatched", async () => {
		const { result } = await runHost(async (n) => [
			await call(n, "execute_code", allowAll()),
			await call(n, "agent_start", allowAll()),
			await call(n, "ask_user_question", allowAll()),
			await call(n, "no_such_tool", allowAll()),
		]);
		for (const r of result as BridgeCallOutcome[]) {
			expect(r).toMatchObject({ ok: false, kind: "refused" });
		}
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
	});
});

describe("code mode: a call takes the turn's own path", () => {
	it("dispatches through the connector and returns its structured content and text", async () => {
		const { result, updates } = await runHost((n) => call(n, "read_thing", allowAll(), { a: 1 }));
		expect(result).toEqual({ ok: true, text: "ok", structured: { n: 1 } });
		expect(mcpMock.callMcpTool).toHaveBeenCalledTimes(1);
		expect(mcpMock.callMcpTool.mock.calls[0][1]).toBe("read_thing");
		const nestedCall = updates.find(
			(u) =>
				u.type === MessageUpdateType.Tool &&
				u.subtype === MessageToolUpdateType.Call &&
				u.parentUuid
		);
		expect(nestedCall).toMatchObject({ parentUuid: "parent", call: { name: "read_thing" } });
		const frames = updates.filter(
			(u) => u.type === MessageUpdateType.Tool && u.uuid === nestedCall?.uuid
		);
		expect(frames.map((u) => u.subtype)).toContain(MessageToolUpdateType.Result);
	});

	it("never runs a tool the blocker has refused", async () => {
		const toolBlocker = createToolBlocker();
		for (let i = 0; i < 10; i++) toolBlocker.recordFailure("read_thing", "401 unauthorized");
		const { result } = await runHost((n) => call(n, "read_thing", allowAll()), { toolBlocker });
		expect(result).toMatchObject({ ok: false });
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
	});

	it("reports a tool's own error as a failure with its message", async () => {
		mcpMock.callMcpTool.mockResolvedValue(mcp({ text: "bad filter", isError: true }));
		const { result } = await runHost((n) => call(n, "read_thing", allowAll()));
		expect(result).toMatchObject({ ok: false, kind: "failed", error: "bad filter" });
	});

	it("refuses a call that would ask the person for input mid-call", async () => {
		mcpMock.callMcpTool.mockResolvedValue(
			mcp({ inputRequired: { inputRequests: {} } } as unknown as Partial<McpToolTextResponse>)
		);
		const { result } = await runHost((n) => call(n, "read_thing", allowAll()));
		expect(result).toMatchObject({ ok: false, kind: "failed" });
	});
});

describe("code mode: approvals hold the run, not the turn", () => {
	const manual = (approved: string[] = []) => ({
		toolApproval: {
			policy: "manual" as const,
			approvedTools: new Set(approved),
			webFetchAllowedUrls: new Set<string>(),
		},
	});

	it("does not ask for a read-only tool, and asks for the rest with the card's target", async () => {
		const ask = allowAll();
		await runHost(async (n) => {
			await call(n, "read_thing", ask);
			await call(n, "do_thing", ask, { x: 1 });
		}, manual());
		expect(ask).toHaveBeenCalledTimes(1);
		expect(ask).toHaveBeenCalledWith(
			expect.objectContaining({
				tool: "hf:do_thing",
				args: { x: 1 },
				mcp: { server: "hf", toolName: "do_thing" },
			})
		);
		expect(mcpMock.callMcpTool).toHaveBeenCalledTimes(2);
	});

	it("a declined call raises in the script and is never dispatched", async () => {
		const ask = vi.fn(async () => ({ allow: false, reason: "The person declined." }));
		const { result, updates } = await runHost((n) => call(n, "do_thing", ask), manual());
		expect(result).toMatchObject({ ok: false, kind: "declined", error: "The person declined." });
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
		expect(updates.some((u) => u.subtype === MessageToolUpdateType.Error)).toBe(true);
	});

	it("'for the conversation' covers the run's later calls to that tool", async () => {
		const ask = vi.fn(
			async () => ({ allow: true, forConversation: true }) as NestedApprovalDecision
		);
		await runHost(async (n) => {
			await call(n, "do_thing", ask);
			await call(n, "do_thing", ask);
		}, manual());
		expect(ask).toHaveBeenCalledTimes(1);
		expect(mcpMock.callMcpTool).toHaveBeenCalledTimes(2);
	});

	it("an earlier grant skips the card", async () => {
		const ask = allowAll();
		await runHost((n) => call(n, "do_thing", ask), manual(["hf:do_thing"]));
		expect(ask).not.toHaveBeenCalled();
	});

	it("a scheduled run with nobody to ask refuses the call without a card", async () => {
		const ask = allowAll();
		const { result } = await runHost((n) => call(n, "do_thing", ask), {
			toolApproval: { ...manual().toolApproval, unattended: true },
		});
		expect(ask).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ok: false });
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
	});
});
