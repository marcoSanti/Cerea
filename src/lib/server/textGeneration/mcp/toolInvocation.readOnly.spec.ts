import { describe, it, expect, vi, beforeEach } from "vitest";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { parseToolArguments } from "./toolArgs";
import type { ExecuteToolCallsParams, NormalizedToolCall } from "./toolInvocation";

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

const SERVERS = [
	{ name: "gitlab", url: "https://gitlab.test/mcp" },
	{ name: "Browser · on box", url: "machine://dev1/cerea-playwright?user=u" },
];
const MAPPING = {
	read: {
		fnName: "read",
		server: "gitlab",
		tool: "read",
		annotations: { readOnlyHint: true },
	},
	both: {
		fnName: "both",
		server: "gitlab",
		tool: "both",
		annotations: { readOnlyHint: true, destructiveHint: true },
	},
	write: { fnName: "write", server: "gitlab", tool: "write" },
	snap: {
		fnName: "snap",
		server: "Browser · on box",
		tool: "snap",
		annotations: { readOnlyHint: true },
	},
};
const call = (name: string): NormalizedToolCall => ({ id: `id_${name}`, name, arguments: "{}" });

const manual = (extra: Partial<NonNullable<ExecuteToolCallsParams["toolApproval"]>> = {}) => ({
	policy: "manual" as const,
	approvedTools: new Set<string>(),
	webFetchAllowedUrls: new Set<string>(),
	...extra,
});

async function drain(
	calls: NormalizedToolCall[],
	toolApproval: ExecuteToolCallsParams["toolApproval"]
) {
	const events = [];
	for await (const event of executeToolCalls({
		calls,
		mapping: MAPPING,
		servers: SERVERS,
		parseArgs: parseToolArguments,
		toPrimitive: (v: unknown) =>
			typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined,
		processToolOutput: (text: string) => ({ annotated: text, sources: [] }),
		...(toolApproval ? { toolApproval } : {}),
	})) {
		events.push(event);
	}
	return events;
}

const updates = (events: Awaited<ReturnType<typeof drain>>) =>
	events.flatMap((e) =>
		e.type === "update" && e.update.type === MessageUpdateType.Tool ? [e.update] : []
	);
/** With no chat to ask in, a call that needs a card ends in this error: how a test sees "queued". */
const askedCard = (events: Awaited<ReturnType<typeof drain>>) =>
	updates(events).some(
		(u) =>
			u.subtype === MessageToolUpdateType.Error && u.message.includes("approval could not be shown")
	);

beforeEach(() => {
	mcpMock.callMcpTool.mockReset();
	mcpMock.callMcpTool.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
});

describe("a connector's read-only tool in Ask mode", () => {
	it("runs without a card, and the call update says why", async () => {
		const events = await drain([call("read")], manual());
		expect(mcpMock.callMcpTool).toHaveBeenCalledTimes(1);
		expect(askedCard(events)).toBe(false);
		const callUpdate = updates(events).find((u) => u.subtype === MessageToolUpdateType.Call);
		expect(callUpdate).toMatchObject({ readOnlyNoAsk: true });
	});

	it("still asks for a tool without the hint, or one that is also destructive", async () => {
		for (const name of ["write", "both"]) {
			mcpMock.callMcpTool.mockClear();
			const events = await drain([call(name)], manual());
			expect(askedCard(events)).toBe(true);
			expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
			const callUpdate = updates(events).find((u) => u.subtype === MessageToolUpdateType.Call);
			expect(callUpdate).not.toHaveProperty("readOnlyNoAsk");
		}
	});

	it("is not applied to the managed Playwright server, which keeps its own gate", async () => {
		const events = await drain([call("snap")], manual());
		const callUpdate = updates(events).find((u) => u.subtype === MessageToolUpdateType.Call);
		expect(callUpdate).not.toHaveProperty("readOnlyNoAsk");
	});

	it("does not label a call under Allow or one already granted", async () => {
		for (const approval of [
			manual({ policy: "always-allow" }),
			manual({ approvedTools: new Set(["gitlab:read"]) }),
		]) {
			const events = await drain([call("read")], approval);
			const callUpdate = updates(events).find((u) => u.subtype === MessageToolUpdateType.Call);
			expect(callUpdate).not.toHaveProperty("readOnlyNoAsk");
		}
	});

	it("runs in a scheduled run that cannot ask, where other tools are refused", async () => {
		const unattended = manual({ unattended: true });
		const events = await drain([call("read"), call("write")], unattended);
		expect(mcpMock.callMcpTool).toHaveBeenCalledTimes(1);
		const refusals = updates(events).filter((u) => u.subtype === MessageToolUpdateType.Error);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toMatchObject({ message: expect.stringContaining("gitlab:write") });
	});
});
