/**
 * Context control at the dispatch level (ADR 0144 section 5): the tool runner keeps the whole
 * result (what is stored, shown, and read by the gate's ref cache and the download parser), and
 * the request the model reads is the trimmed view of the same messages.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { parseToolArguments } from "./toolArgs";
import type { NormalizedToolCall } from "./toolInvocation";
import {
	OLD_PAGE_TEXT_NOTE,
	playwrightToolOf,
	trimPlaywrightPageText,
} from "#lib/server/browser/playwrightTrim.ts";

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
const { resetPlaywrightStates, playwrightStateFor, playwrightKey } =
	await import("#lib/server/browser/playwrightGate.ts");

const SERVER_NAME = "Browser · on e2e-box";
const SERVERS = [
	{
		name: SERVER_NAME,
		url: "machine://0123456789abcdef01234567/cerea-playwright?user=76543210fedcba9876543210",
	},
];
const MAPPING = Object.fromEntries(
	["browser_snapshot", "browser_click"].map((tool) => [
		tool,
		{ fnName: tool, server: SERVER_NAME, tool },
	])
);

const page = (n: number, tag: string) =>
	[
		"### Page",
		`- Page URL: https://shop.example.com/${tag}`,
		"### Snapshot",
		"```yaml",
		`- button "Save ${tag}" [ref=e5]`,
		...Array.from({ length: n }, (_, i) => `- link "Item ${i}" [ref=e${i + 10}]`),
		"```",
	].join("\n");

const toPrimitive = (v: unknown) =>
	typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined;

async function runRound(call: NormalizedToolCall, conversationId: ObjectId) {
	const events = [];
	for await (const event of executeToolCalls({
		calls: [call],
		mapping: MAPPING,
		servers: SERVERS,
		parseArgs: parseToolArguments,
		toPrimitive,
		processToolOutput: (text) => ({ annotated: text, sources: [] }),
		elicitation: { conversationId },
		toolApproval: { policy: "manual", approvedTools: new Set(), webFetchAllowedUrls: new Set() },
	})) {
		events.push(event);
	}
	const done = events.find((e) => e.type === "complete");
	if (done?.type !== "complete") throw new Error("no completion");
	return { events, summary: done.summary };
}

beforeEach(() => {
	mcpMock.callMcpTool.mockReset();
	resetPlaywrightStates();
});

describe("Playwright context control across rounds", () => {
	it("stores and shows every page whole, and sends the model the latest page only", async () => {
		const conversationId = new ObjectId();
		let n = 0;
		mcpMock.callMcpTool.mockImplementation(async () => ({
			text: page(50, `p${++n}`),
			isError: false,
		}));
		let messages: ChatCompletionMessageParam[] = [{ role: "user", content: "browse" }];
		const shown: string[] = [];
		const stored: string[] = [];
		for (let i = 1; i <= 3; i += 1) {
			const call: NormalizedToolCall = { id: `c${i}`, name: "browser_snapshot", arguments: "{}" };
			const { events, summary } = await runRound(call, conversationId);
			messages = [
				...messages,
				{
					role: "assistant",
					content: null,
					tool_calls: [
						{ id: call.id, type: "function", function: { name: call.name, arguments: "{}" } },
					],
				},
				...(summary.toolMessages ?? []),
			];
			stored.push(...(summary.toolRuns ?? []).map((r) => r.output));
			for (const e of events) {
				if (
					e.type === "update" &&
					e.update.type === MessageUpdateType.Tool &&
					e.update.subtype === MessageToolUpdateType.Result
				) {
					const result = e.update.result;
					if ("outputs" in result) shown.push(String(result.outputs?.[0]?.text ?? ""));
				}
			}
		}
		// What the runner stored and showed is each page, whole.
		expect(stored).toHaveLength(3);
		for (const [i, text] of stored.entries()) {
			expect(text).toContain(`Save p${i + 1}`);
			expect(text).toContain('link "Item 49"');
		}
		expect(shown).toEqual(stored);
		// The gate's ref cache read the latest result whole.
		const state = playwrightStateFor(
			playwrightKey({ serverCfg: SERVERS[0], conversationId: conversationId.toString() })
		);
		expect(state.refs.get("e5")).toBeDefined();
		expect(state.refs.get("e59")).toBeDefined();

		// The model's request: the first two pages are notes, the latest is whole.
		const forModel = trimPlaywrightPageText(messages, playwrightToolOf(MAPPING, SERVERS));
		const read = forModel.filter((m) => m.role === "tool").map((m) => m.content as string);
		expect(read[0]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(read[0]).toContain("https://shop.example.com/p1");
		expect(read[1]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(read[2]).toContain('link "Item 49"');
		// The messages the loop keeps are untouched, so the next round trims afresh.
		expect(
			messages
				.filter((m) => m.role === "tool")
				.every((m) => (m.content as string).includes("Item 49"))
		).toBe(true);
	});
});
