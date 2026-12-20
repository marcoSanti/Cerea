/**
 * Parity with the `browse` tool (ADR 0144 §7) at the dispatch hook: a download a Playwright call
 * finished reaches the conversation, and two runs that want one computer's browser are serialised
 * by the lease, the second getting a tool error it can read.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { parseToolArguments } from "./toolArgs";
import type { NormalizedToolCall } from "./toolInvocation";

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
const attachMock = vi.hoisted(() => ({ calls: [] as Array<{ name: string; bytes: Buffer }> }));
vi.mock("#lib/server/files/uploadFile.ts", () => ({
	writeAttachmentBytes: vi.fn(async (file: { name: string; type: string }, buf: ArrayBuffer) => {
		attachMock.calls.push({ name: file.name, bytes: Buffer.from(buf) });
		return { type: "hash", value: `sha-${file.name}`, mime: file.type };
	}),
}));
vi.mock("#lib/server/browser/approvals.ts", () => ({
	createElicitationApprover: () => async () => ({ verdict: "approved", id: "a1" }),
}));

const { executeToolCalls } = await import("./toolInvocation");
const { resetPlaywrightStates } = await import("#lib/server/browser/playwrightGate.ts");
const { createBrowserLeaseScope } = await import("#lib/server/browser/playwrightLease.ts");
const { memoryLeaseStore } = await import("#lib/server/browser/lease.ts");

const DEVICE = "0123456789abcdef01234567";
const USER = "76543210fedcba9876543210";
const SERVERS = [
	{ name: "cerea-playwright", url: `machine://${DEVICE}/cerea-playwright?user=${USER}` },
];
const MAPPING = Object.fromEntries(
	["browser_snapshot", "browser_click", "browser_evaluate", "browser_take_screenshot"].map(
		(tool) => [tool, { fnName: tool, server: "cerea-playwright", tool }]
	)
);
const toPrimitive = (v: unknown) =>
	typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined;
const call = (name: string, args: Record<string, unknown> = {}): NormalizedToolCall => ({
	id: `c-${name}`,
	name,
	arguments: JSON.stringify(args),
});

const SNAPSHOT_TEXT = [
	"### Page",
	"- Page URL: https://shop.example.com/invoices",
	"### Snapshot",
	"```yaml",
	'- link "Download invoice" [ref=e7]',
	"```",
].join("\n");

const FILE = Buffer.from("%PDF-1.4 invoice");
const sha = createHash("sha256").update(FILE).digest("hex");

async function drain(
	calls: NormalizedToolCall[],
	extra: Partial<Parameters<typeof executeToolCalls>[0]> = {}
) {
	const events = [];
	for await (const event of executeToolCalls({
		calls,
		mapping: MAPPING,
		servers: SERVERS,
		parseArgs: parseToolArguments,
		toPrimitive,
		processToolOutput: (text) => ({ annotated: text, sources: [] }),
		elicitation: { conversationId: new ObjectId() },
		toolApproval: {
			policy: "always-allow",
			approvedTools: new Set(),
			webFetchAllowedUrls: new Set(),
		},
		...extra,
	})) {
		events.push(event);
	}
	return events;
}
const complete = (events: Awaited<ReturnType<typeof drain>>) => {
	const done = events.find((e) => e.type === "complete");
	if (done?.type !== "complete") throw new Error("no completion");
	return done.summary;
};
const updates = (events: Awaited<ReturnType<typeof drain>>) =>
	events.flatMap((e) => (e.type === "update" ? [e.update] : []));

/** The machine: Playwright MCP (a link that downloads) and cerea-files (the download folder). */
function machine({ downloads }: { downloads: boolean }) {
	mcpMock.callMcpTool.mockImplementation(
		async (server: { name: string }, tool: string, args: Record<string, unknown>) => {
			if (server.name === "cerea-files") {
				if (args.name !== "invoice.pdf") return { text: "not found", isError: true };
				if (args.length === 0) {
					return { text: JSON.stringify({ size: FILE.length, sha256: sha }), isError: false };
				}
				return {
					text: JSON.stringify({
						offset: 0,
						length: FILE.length,
						eof: true,
						base64: FILE.toString("base64"),
					}),
					isError: false,
				};
			}
			if (tool === "browser_snapshot") return { text: SNAPSHOT_TEXT, isError: false };
			if (tool === "browser_evaluate") {
				return {
					text: `### Result\n\`\`\`json\n${JSON.stringify({ tag: "a", href: "https://shop.example.com/i.pdf", download: true })}\n\`\`\``,
					isError: false,
				};
			}
			if (tool === "browser_take_screenshot") {
				return {
					text: "",
					isError: false,
					content: [{ type: "image", data: "AAAA", mimeType: "image/jpeg" }],
				};
			}
			return {
				text: [
					"### Ran Playwright code",
					"### Events",
					...(downloads
						? [
								'- Downloaded file invoice.pdf to "/home/u/galopin/browser/playwright-out/invoice.pdf"',
							]
						: []),
					SNAPSHOT_TEXT,
				].join("\n"),
				isError: false,
			};
		}
	);
}

beforeEach(() => {
	resetPlaywrightStates();
	mcpMock.callMcpTool.mockReset();
	attachMock.calls.length = 0;
});

describe("a download in the Playwright browser", () => {
	it("reaches the conversation, and the model is told where it went", async () => {
		machine({ downloads: true });
		await drain([call("browser_snapshot")]);
		const events = await drain([
			call("browser_click", { target: "e7", element: "Download invoice" }),
		]);
		expect(attachMock.calls).toEqual([{ name: "invoice.pdf", bytes: FILE }]);
		const file = updates(events).find((u) => u.type === MessageUpdateType.File);
		expect(file).toMatchObject({ name: "invoice.pdf", sha: "sha-invoice.pdf" });
		const output = complete(events)
			.toolMessages.map((m) => String(m.content))
			.join("\n");
		expect(output).toContain("invoice.pdf");
		expect(output).toMatch(/saved to this conversation/);
	});

	it("is not looked for when the result reports no download, and a snapshot's page text cannot fake one", async () => {
		machine({ downloads: false });
		await drain([call("browser_snapshot")]);
		await drain([call("browser_click", { target: "e7", element: "Download invoice" })]);
		expect(attachMock.calls).toHaveLength(0);
		expect(
			mcpMock.callMcpTool.mock.calls.some((c) => (c[0] as { name: string }).name === "cerea-files")
		).toBe(false);
	});
});

describe("one browser per computer", () => {
	it("serialises a chat turn and a task: the second gets the busy error and dispatches nothing", async () => {
		machine({ downloads: false });
		const store = memoryLeaseStore();
		const turn = createBrowserLeaseScope({ store, nameOf: async () => "Studio" });
		const task = createBrowserLeaseScope({ store, nameOf: async () => "Studio" });
		const first = await drain([call("browser_snapshot")], { browserLeases: turn });
		expect(
			updates(first).some(
				(u) => u.type === MessageUpdateType.Tool && u.subtype === MessageToolUpdateType.Error
			)
		).toBe(false);
		mcpMock.callMcpTool.mockClear();
		const second = await drain([call("browser_snapshot")], { browserLeases: task });
		const error = updates(second).find(
			(u) => u.type === MessageUpdateType.Tool && u.subtype === MessageToolUpdateType.Error
		);
		expect(error).toMatchObject({
			message: "The browser on Studio is busy with another task; try again when it finishes.",
		});
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
		// The first run ends: the computer is free for the second.
		await turn.releaseAll();
		const third = await drain([call("browser_snapshot")], { browserLeases: task });
		expect(
			updates(third).some(
				(u) => u.type === MessageUpdateType.Tool && u.subtype === MessageToolUpdateType.Error
			)
		).toBe(false);
		await task.releaseAll();
	});

	it("lets the calls of one run use the browser together", async () => {
		machine({ downloads: false });
		const run = createBrowserLeaseScope({
			store: memoryLeaseStore(),
			nameOf: async () => "Studio",
		});
		const events = await drain([call("browser_snapshot"), call("browser_take_screenshot")], {
			browserLeases: run,
		});
		expect(
			updates(events).some(
				(u) => u.type === MessageUpdateType.Tool && u.subtype === MessageToolUpdateType.Error
			)
		).toBe(false);
		await run.releaseAll();
	});
});
