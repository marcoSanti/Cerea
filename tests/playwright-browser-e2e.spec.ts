/**
 * The chat drives the Playwright browser end to end, with approvals (ADR 0144, #666 + #667).
 *
 * Nothing is stubbed between the chat and the page except the model: a real `galopin run
 * --connectors-only`, paired to the app, with `galopin browser setup --engine playwright` and
 * `enable --engine playwright --headless` run as a user would run them (the real pinned
 * `@playwright/mcp`, headless Chromium), a local page with a form, and a
 * scripted model that calls the browser tools. What is read back is what the user sees (the
 * approval card, with its screenshot) and what the page's own server received.
 *
 * It needs npm's registry (the engine installs `@playwright/mcp` from a lockfile and downloads a Chromium)
 * so it skips in CI unless `E2E_PLAYWRIGHT_ENGINE=1` says the job has it.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "playwright/test";
import { test, expect, E2E_APP_URL, type MockOpenAIControl } from "./fixtures";
import {
	playwrightEngineUnavailable,
	seedUser,
	startMachine,
	type Machine,
} from "./machineHarness";

const SERVER = "cerea-playwright";
// Refs of the page below on its first load in a browser, as @playwright/mcp numbers its snapshot
// (it walks the tree in order); a later load numbers them `f1e5` and so on.
const FIELD = "e5";
const SAVE = "e6";

interface PageServer {
	port: number;
	posts: string[];
	stop(): Promise<void>;
}

/** A page with a text field, a Save button that POSTs, and a link to another origin (localhost, not 127.0.0.1). */
async function startPage(): Promise<PageServer> {
	const posts: string[] = [];
	const server: Server = createServer((req, res) => {
		if (req.method === "POST") {
			let body = "";
			req.on("data", (d) => (body += d));
			req.on("end", () => {
				posts.push(body);
				res.setHeader("content-type", "text/html");
				res.end("<!doctype html><title>Saved</title><h1>Saved</h1>");
			});
			return;
		}
		const port = (server.address() as AddressInfo).port;
		res.setHeader("content-type", "text/html");
		res.end(`<!doctype html><title>Form page</title><h1>Contact</h1>
<form method="POST" action="/save"><label>Note <input name="note" type="text"></label><button type="submit">Save</button></form>
<a href="http://localhost:${port}/elsewhere">Other site</a>`);
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	return {
		port: (server.address() as AddressInfo).port,
		posts,
		stop: () => new Promise((ok) => server.close(() => ok())),
	};
}

interface ToolResult {
	name: string;
	content: string;
}

/** The tool calls the model has had answered in its latest request of a conversation, in order. */
async function toolResults(mock: MockOpenAIControl, conversationId: string): Promise<ToolResult[]> {
	const reqs = (await mock.requests()).filter(
		(r) => r.conversationId === conversationId && r.stream
	);
	const messages = (reqs.at(-1)?.body.messages ?? []) as Array<{
		role: string;
		content: unknown;
		tool_calls?: Array<{ id: string; function: { name: string } }>;
		tool_call_id?: string;
	}>;
	const names = new Map<string, string>();
	for (const m of messages) for (const c of m.tool_calls ?? []) names.set(c.id, c.function.name);
	return messages
		.filter((m) => m.role === "tool")
		.map((m) => ({
			name: names.get(m.tool_call_id ?? "") ?? "?",
			content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
		}));
}

test.describe("the chat drives the Playwright browser", () => {
	test.skip(playwrightEngineUnavailable() !== null, playwrightEngineUnavailable() ?? "");
	test.describe.configure({ timeout: 300_000 });

	let machine: Machine | null = null;
	let site: PageServer | null = null;
	test.afterEach(async () => {
		await machine?.stop();
		await site?.stop();
		machine = null;
		site = null;
	});

	async function pair(page: Page, db: import("mongodb").Db, sessionId: string) {
		const sub = `e2e-${randomUUID()}`;
		const userId = await seedUser(db, sessionId, sub);
		machine = await startMachine({ sub, connectorsOnly: true, playwrightEngine: true });
		const pageServer = await startPage();
		site = pageServer;
		await expect
			.poll(async () => db.collection("codeDevices").findOne({ name: machine?.name }), {
				timeout: 30_000,
			})
			.not.toBeNull();
		const device = await db.collection("codeDevices").findOne({ name: machine?.name });
		const deviceId = String(device?._id);
		const confirm = await page.request.patch(`${E2E_APP_URL}/api/v2/code/devices?id=${deviceId}`, {
			headers: { origin: E2E_APP_URL, "content-type": "application/json" },
			data: { action: "confirm" },
		});
		expect(confirm.ok(), await confirm.text()).toBe(true);
		await db
			.collection("connectorSwitches")
			.insertOne({ userId, on: [`local:${deviceId}:${SERVER}`], off: [] } as never);
		await db
			.collection("settings")
			.updateOne({ userId }, { $set: { toolApprovalPolicy: "manual" } });
		return pageServer;
	}

	async function newChat(page: Page): Promise<string> {
		const res = await page.request.post(`${E2E_APP_URL}/conversation`, {
			headers: { origin: E2E_APP_URL, "content-type": "application/json" },
			data: { model: "test-org/test-model" },
		});
		const id = ((await res.json()) as { conversationId: string }).conversationId;
		await page.goto(`${E2E_APP_URL}/conversation/${id}`);
		return id;
	}

	let turnNo = 0;
	/** One user turn whose model makes these calls, then says `done`. */
	async function turn(
		page: Page,
		mock: MockOpenAIControl,
		conversationId: string,
		calls: Array<{ name: string; args: object }>,
		done: string
	) {
		turnNo += 1;
		await mock.setScenario(conversationId, {
			toolCalls: calls.map((c, i) => ({
				id: `call_${turnNo}_${i}`,
				name: c.name,
				arguments: JSON.stringify(c.args),
			})),
			content: [done],
			finishReason: "stop",
		});
		await page.getByPlaceholder("Ask anything").fill(`go ${turnNo}`);
		await page.getByRole("button", { name: "Send message" }).click();
	}

	const loadBrowser = async (page: Page, mock: MockOpenAIControl, id: string) => {
		await turn(page, mock, id, [{ name: "load_tools", args: { connectors: [SERVER] } }], "Loaded.");
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText("Loaded.", {
			timeout: 90_000,
		});
	};

	const card = (page: Page) => page.getByTestId("browse-approval");

	/** Navigate, snapshot, type and click Save: the script of the first two tests. */
	const formTurn = (port: number) => [
		{ name: "browser_navigate", args: { url: `http://127.0.0.1:${port}/` } },
		{ name: "browser_snapshot", args: {} },
		{ name: "browser_type", args: { element: "Note", target: FIELD, text: "hello" } },
		{ name: "browser_click", args: { element: "Save", target: SAVE } },
	];

	test("looking and typing do not ask; Save asks, with a screenshot, and approving posts", async ({
		page,
		db,
		session,
		mockOpenAI,
	}) => {
		const site = await pair(page, db, session.sessionId);
		const id = await newChat(page);
		await loadBrowser(page, mockOpenAI, id);

		await turn(page, mockOpenAI, id, formTurn(site.port), "Saved it.");
		await expect(card(page)).toBeVisible({ timeout: 90_000 });
		// One card, for Save: the screenshot of the target is on it, and nothing was posted yet.
		await expect(card(page)).toHaveCount(1);
		await expect(page.getByTestId("browse-approval-screenshot")).toBeVisible();
		await expect(page.getByTestId("browse-approval-url")).toContainText(`127.0.0.1:${site.port}`);
		expect(site.posts).toEqual([]);

		await page.getByRole("button", { name: "Allow this action" }).click();
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
			"Saved it.",
			{ timeout: 90_000 }
		);
		await expect.poll(() => site.posts, { timeout: 15_000 }).toEqual(["note=hello"]);

		// What the model is offered (the connector is loaded by now): the engine's tools, never the three
		// the ceiling takes out.
		const lastRequest = (await mockOpenAI.requests())
			.filter((r) => r.conversationId === id && r.stream)
			.at(-1);
		const offered = new Set(
			((lastRequest?.body.tools ?? []) as Array<{ function: { name: string } }>).map(
				(t) => t.function.name
			)
		);
		for (const name of [
			"browser_navigate",
			"browser_snapshot",
			"browser_click",
			"browser_evaluate",
		])
			expect(offered, `offered tools: ${[...offered].join(", ")}`).toContain(name);
		for (const name of ["browser_run_code_unsafe", "browser_network_request", "browser_close"])
			expect(offered).not.toContain(name);

		const results = (await toolResults(mockOpenAI, id)).filter((r) =>
			r.name.startsWith("browser_")
		);
		expect(results.map((r) => r.name)).toEqual([
			"browser_navigate",
			"browser_snapshot",
			"browser_type",
			"browser_click",
		]);
		for (const r of results) expect(r.content, r.name).not.toMatch(/refus|not allowed|denied/i);
	});

	test("declining Save: nothing is posted, the model gets a tool error and the turn goes on", async ({
		page,
		db,
		session,
		mockOpenAI,
	}) => {
		const site = await pair(page, db, session.sessionId);
		const id = await newChat(page);
		await loadBrowser(page, mockOpenAI, id);
		await turn(page, mockOpenAI, id, formTurn(site.port), "Carried on after the refusal.");
		await expect(card(page)).toBeVisible({ timeout: 90_000 });
		await page.getByRole("button", { name: "Deny" }).click();
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
			"Carried on after the refusal.",
			{ timeout: 90_000 }
		);
		expect(site.posts).toEqual([]);
		const click = (await toolResults(mockOpenAI, id)).find((r) => r.name === "browser_click");
		expect(click?.content).toBeTruthy();
		expect(click?.content).toMatch(/declin|denied|refus|not allowed|did not allow/i);
	});

	test("browser_evaluate asks once per site per chat; a link to another origin asks", async ({
		page,
		db,
		session,
		mockOpenAI,
	}) => {
		const site = await pair(page, db, session.sessionId);
		const id = await newChat(page);
		await loadBrowser(page, mockOpenAI, id);
		const evaluate = { name: "browser_evaluate", args: { function: "() => document.title" } };
		const open = { name: "browser_navigate", args: { url: `http://127.0.0.1:${site.port}/` } };

		await turn(page, mockOpenAI, id, [open, evaluate], "First evaluate done.");
		await expect(card(page)).toBeVisible({ timeout: 90_000 });
		await expect(page.getByTestId("browse-approval-reason")).toBeVisible();
		await page.getByRole("button", { name: "Allow on this site for this chat" }).click();
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
			"First evaluate done.",
			{ timeout: 90_000 }
		);

		// The same site, the same chat: no card this time, the turn runs to its end.
		await turn(page, mockOpenAI, id, [evaluate], "Second evaluate done.");
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
			"Second evaluate done.",
			{ timeout: 90_000 }
		);
		await expect(card(page)).toHaveCount(0);
		const second = (await toolResults(mockOpenAI, id)).filter((r) => r.name === "browser_evaluate");
		expect(second.at(-1)?.content).toContain("Form page");

		// A link that leaves for another origin asks (a new domain), and declining keeps the page. Refs
		// are numbered afresh on each navigation (`e7` the first time, `f1e7` the second), so the link's
		// is read from the snapshot the model was actually given.
		await turn(page, mockOpenAI, id, [open, { name: "browser_snapshot", args: {} }], "Looked.");
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText("Looked.", {
			timeout: 90_000,
		});
		const snapshot = (await toolResults(mockOpenAI, id))
			.filter((r) => r.name === "browser_snapshot")
			.at(-1)?.content;
		const linkRef = /link "Other site" \[ref=([^\]]+)\]/.exec(snapshot ?? "")?.[1];
		expect(linkRef, snapshot).toBeTruthy();
		await turn(
			page,
			mockOpenAI,
			id,
			[{ name: "browser_click", args: { element: "Other site", target: linkRef } }],
			"Link handled."
		);
		await expect(card(page)).toBeVisible({ timeout: 90_000 });
		await expect(page.getByTestId("browse-approval")).toContainText("localhost");
		await expect(page.getByTestId("browse-approval-reason")).toContainText(
			"It leaves for another site."
		);
		await page.getByRole("button", { name: "Deny" }).click();
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
			"Link handled.",
			{ timeout: 90_000 }
		);
	});

	test("the engine's entry in mcp.json lists no excluded tool", async ({ page, db, session }) => {
		const root = await pair(page, db, session.sessionId).then(() => machine?.root ?? "");
		const { readFileSync } = await import("node:fs");
		const { join } = await import("node:path");
		const cfg = JSON.parse(readFileSync(join(root, "state", "mcp.json"), "utf8")) as {
			mcpServers: Record<string, { allowedTools: string[] }>;
		};
		const allowed = cfg.mcpServers[SERVER].allowedTools;
		expect(allowed).toContain("browser_click");
		for (const name of ["browser_run_code_unsafe", "browser_network_request", "browser_close"])
			expect(allowed).not.toContain(name);
	});
});
