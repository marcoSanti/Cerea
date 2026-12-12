/**
 * Screenshots for the user docs (docs/assets), taken from the real app with fake data: the hermetic
 * e2e stack (mock gateway, fake machine), a user called Ada, example.org addresses, nothing real.
 * How to run it: docs/dev/ui-screenshots.md. PNGs land in $SHOTS_OUT; finish.py turns them into
 * the WebP files the docs use.
 */
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { Page } from "playwright/test";
import { test, expect, E2E_APP_BASE, type TestSession } from "../../tests/fixtures.ts";
import { seedUser } from "../../tests/machineHarness.ts";
import { emptyModel } from "../../tests/fake-machine.ts";
import {
	TITLES,
	signInAda,
	seedChats,
	useModel,
	send,
	retitle,
	docChat,
	connectFake,
	confirmPairing,
	shopModel,
	text,
	MIN,
	openShop,
	openWaiting,
	phonePage,
} from "./common.ts";

const OUT = process.env.SHOTS_OUT ?? "/var/tmp/shots-tmp/out";
mkdirSync(OUT, { recursive: true });
const ONLY = process.env.SHOTS_ONLY; // a regexp on the test title

const DESKTOP = { width: 1280, height: 800 };
test.use({
	viewport: DESKTOP,
	deviceScaleFactor: 1.25,
	timezoneId: "Europe/Rome",
	locale: "en-GB",
});
// eslint-disable-next-line no-empty-pattern
test.beforeEach(({}, info) => {
	if (ONLY && !new RegExp(ONLY).test(info.title)) test.skip();
});

async function shoot(page: Page, name: string, css = false) {
	await page.waitForTimeout(700);
	await page.screenshot({ path: `${OUT}/${name}.png`, ...(css ? { scale: "css" as const } : {}) });
}

for (const scheme of ["light", "dark"] as const) {
	test(`home chat ${scheme}`, async ({ page, db, session, mockOpenAI }) => {
		await page.setViewportSize({ width: 1440, height: 960 });
		await page.emulateMedia({ colorScheme: scheme });
		const userId = await signInAda(db, session);
		await docChat(page, db, userId, mockOpenAI);
		await page.mouse.move(700, 600);
		await shoot(page, `cerea-chat-${scheme}`, true);
	});
}

test("chat new chat", async ({ page, db, session }) => {
	await signInAda(db, session, TITLES);
	await page.goto(`${E2E_APP_BASE}/`);
	// The new chat screen: the logo and the product name above the composer, with the starter chips.
	await expect(page.getByText("Draft a document")).toBeVisible();
	await shoot(page, "chat-new-chat");
});

test("chat artifact table", async ({ page, db, session, mockOpenAI }) => {
	const userId = await signInAda(db, session, TITLES);
	await useModel(db, userId, "test-org/artifact-tool");
	await mockOpenAI.setDefaultScenario({
		toolCalls: [
			{
				id: "call_table",
				name: "artifact",
				arguments: JSON.stringify({
					command: "create",
					identifier: "note-apps",
					type: "table",
					title: "Comparison of note-taking apps",
					content:
						"App,Price,Best for\nObsidian,Free,Personal notes\nNotion,Free tier,Team wikis\nLogseq,Free,Research outlines\n",
				}),
			},
		],
		content: [
			"I've created a table artifact named **note-apps** that compares Obsidian, Notion and Logseq on price and best use case. You can view, sort and download it from the artifact panel.",
		],
		chunkDelayMs: 5,
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await send(
		page,
		"Make a table artifact comparing three note-taking apps (Obsidian, Notion, Logseq) across price, offline support and best use case. Put the table in an artifact."
	);
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.getByTestId("table-grid")).toBeVisible({ timeout: 30_000 });
	await expect(page.getByText("I've created a table artifact")).toBeVisible({ timeout: 30_000 });
	await retitle(db, page, "Compare note-taking apps");
	await page.goto(`${page.url().split("?")[0]}?artifact=note-apps`);
	await expect(page.getByTestId("table-grid")).toBeVisible({ timeout: 30_000 });
	await shoot(page, "chat-artifact-table");
});

test("chat web search", async ({ page, db, session }) => {
	const userId = await signInAda(db, session, TITLES);
	const call = { name: "web_search", parameters: { query: "SvelteKit latest stable release" } };
	const ids = [randomUUID(), randomUUID(), randomUUID()];
	const now = new Date();
	await db.collection("conversations").insertOne({
		userId,
		model: "test-org/test-model",
		title: "SvelteKit latest stable release",
		rootMessageId: ids[0],
		messages: [
			{
				id: ids[0],
				from: "system",
				content: "",
				ancestors: [],
				children: [ids[1]],
				createdAt: now,
				updatedAt: now,
			},
			{
				id: ids[1],
				from: "user",
				content:
					"What is the latest stable release of SvelteKit? Search the web and answer in two sentences with a source.",
				ancestors: [ids[0]],
				children: [ids[2]],
				createdAt: now,
				updatedAt: now,
			},
			{
				id: ids[2],
				from: "assistant",
				content:
					"The current stable release of SvelteKit is **v2.70.3**, which was published on npm just a few days ago. 【https://www.npmjs.com/package/@sveltejs/kit】",
				ancestors: [ids[0], ids[1]],
				children: [],
				createdAt: now,
				updatedAt: now,
				updates: [
					{ type: "tool", subtype: "call", uuid: "t1", call },
					{
						type: "tool",
						subtype: "result",
						uuid: "t1",
						result: {
							status: "success",
							call,
							outputs: [{ text: "@sveltejs/kit 2.70.3 - npmjs.com" }],
						},
					},
					{
						type: "finalAnswer",
						text: "The current stable release of SvelteKit is **v2.70.3**, which was published on npm just a few days ago. 【https://www.npmjs.com/package/@sveltejs/kit】",
						interrupted: false,
					},
				],
			},
		],
		createdAt: now,
		updatedAt: now,
	} as never);
	const conv = await db
		.collection("conversations")
		.findOne({ title: "SvelteKit latest stable release" });
	await page.goto(`${E2E_APP_BASE}/conversation/${conv?._id}`);
	await expect(page.getByText("v2.70.3")).toBeVisible();
	await shoot(page, "chat-web-search");
});

test("schedules", async ({ page, db, session }) => {
	const userId = await signInAda(db, session, TITLES);
	const fake = await connectFake("ada-workstation", "ada-sub", emptyModel());
	try {
		await confirmPairing(page, "ada-workstation");
		const device = await db.collection("codeDevices").findOne({ userId });
		// Tomorrow at h:00 in Rome (UTC+1 in winter).
		const next = (days: number, h: number) => {
			const now = new Date();
			return new Date(
				Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, h - 1)
			);
		};
		const common = {
			userId,
			timezone: "Europe/Rome",
			anchorAt: new Date(),
			enabled: true,
			consecutiveFailures: 0,
			firedCount: 0,
			createdAt: new Date(),
			updatedAt: new Date(),
		};
		await db.collection("schedules").insertMany([
			{
				...common,
				kind: "agent",
				name: "Nightly test run",
				target: {
					deviceId: String(device?._id),
					workspaceId: "ws-shop",
					sessionMode: "new",
					permissionMode: "ask",
					labels: { machine: "ada-workstation", workspace: "shop-api" },
				},
				prompt: "Run the tests and summarise any failures.",
				recurrence: { type: "daily", at: "09:00" },
				nextRunAt: next(1, 9),
			},
			{
				...common,
				kind: "chat",
				name: "Morning digest",
				target: { mode: "new" },
				prompt: "Summarise yesterday's news about our product.",
				recurrence: { type: "weekdays", at: "08:00" },
				nextRunAt: next(1, 8),
			},
		] as never);
		await page.goto(`${E2E_APP_BASE}/schedules`);
		await expect(page.getByText("Nightly test run")).toBeVisible();
		await expect(page.getByText("Morning digest")).toBeVisible();
		await shoot(page, "schedules");
	} finally {
		fake.close();
	}
});

// ── agents ───────────────────────────────────────────────────────────────────

for (const scheme of ["light", "dark"] as const) {
	test(`agents session waiting ${scheme}`, async ({ page, db, session }) => {
		await page.emulateMedia({ colorScheme: scheme });
		const { fake, deviceId, waiting } = await openShop(page, db, session);
		try {
			await openWaiting(page, `${E2E_APP_BASE}/code?device=${deviceId}&agent=${waiting}`);
			await shoot(page, `agents-session-waiting${scheme === "dark" ? "-dark" : ""}`);
		} finally {
			fake.close();
		}
	});
}

test("agents phone", async ({ browser, db, session, page }) => {
	const { fake, deviceId, waiting } = await openShop(page, db, session);
	try {
		const phone = await phonePage(browser, page);
		await openWaiting(phone, `${E2E_APP_BASE}/code?device=${deviceId}&agent=${waiting}`);
		await shoot(phone, "agents-phone");
		await phone.context().close();
	} finally {
		fake.close();
	}
});

test("agents pair dialog", async ({ page, db, session }) => {
	const userId = await seedUser(db, session.sessionId, "ada-sub");
	await db
		.collection("users")
		.updateOne({ _id: userId }, { $set: { name: "Ada Lovelace", username: "ada.lovelace" } });
	const model = shopModel().model;
	const fake = await connectFake("ada-workstation", "ada-sub", model);
	try {
		await confirmPairing(page, "ada-workstation");
		await page.goto(`${E2E_APP_BASE}/code`);
		await page.getByRole("button", { name: /Pair/ }).first().click();
		await expect(page.getByRole("heading", { name: "Pair a computer" })).toBeVisible();
		await page.setViewportSize({ width: 1280, height: 1800 });
		// The stack answers on a loopback address; the docs show an example.org one.
		await page.evaluate(() => {
			const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				if (n.nodeValue?.includes("127.0.0.1"))
					n.nodeValue = n.nodeValue.replace(
						/http:\/\/127\.0\.0\.1:\d+/g,
						"https://cerea.example.org"
					);
			}
		});
		// Just the dialog: a margin would show the page behind it.
		const box = await page.getByRole("dialog").boundingBox();
		if (!box) throw new Error("no dialog");
		await page.waitForTimeout(700);
		await page.screenshot({
			path: `${OUT}/agents-pair-dialog.png`,
			clip: { x: box.x, y: box.y, width: box.width, height: box.height },
		});
	} finally {
		fake.close();
	}
});

// ── new images ───────────────────────────────────────────────────────────────

test("agents workspace screen", async ({ page, db, session }) => {
	const { fake, deviceId } = await openShop(page, db, session);
	try {
		await page.goto(`${E2E_APP_BASE}/code?device=${deviceId}`);
		await page
			.getByRole("link", { name: /^shop-api/ })
			.first()
			.click();
		await expect(
			page.getByTestId("workspace-screen").getByTestId("workspace-new-session")
		).toBeVisible({ timeout: 30_000 });
		await shoot(page, "agents-workspace-screen");
	} finally {
		fake.close();
	}
});

test("chat share dialog", async ({ page, db, session, mockOpenAI }) => {
	const userId = await signInAda(db, session, TITLES);
	await docChat(page, db, userId, mockOpenAI);
	await page.getByLabel("File panel", { exact: true }).getByTestId("share-link-button").click();
	const dialog = page.getByTestId("share-dialog");
	await expect(dialog.getByTestId("share-preview")).toBeVisible();
	await dialog.getByLabel("Anyone with the link").check();
	await expect(dialog.getByTestId("share-notice")).toBeVisible();
	await shoot(page, "chat-share-dialog");
});

test("workspace agents connectors", async ({ page, db, session }) => {
	const userId = await seedUser(db, session.sessionId, "ada-sub");
	await db
		.collection("users")
		.updateOne({ _id: userId }, { $set: { name: "Ada Lovelace", username: "ada.lovelace" } });
	await seedChats(db, userId, TITLES);
	const notes = (name: string, description: string) => ({
		name,
		description,
		tools: [{ name: "search", description: "Search", handler: () => "ok" }],
	});
	const fake = await connectFake("ada-workstation", "ada-sub", shopModel().model, {
		servers: [
			notes("notes", "Notes kept on this computer"),
			notes("calendar", "Your calendar, read only"),
		],
	});
	try {
		await confirmPairing(page, "ada-workstation");
		await page.setViewportSize({ width: 1280, height: 1400 });
		await page.goto(`${E2E_APP_BASE}/workspace?tab=agents`);
		const heading = page.getByText("Connectors your agents may use", { exact: true });
		await expect(heading).toBeAttached({ timeout: 30_000 });
		await expect(
			page.getByText("Apps on my computers may use these connectors too")
		).toBeAttached();
		// The apps switch at the bottom of the window, so the whole list above it shows.
		await page
			.getByText("Apps on my computers may use these connectors too")
			.evaluate((el) => el.scrollIntoView({ block: "end" }));
		await shoot(page, "workspace-agents-connectors");
	} finally {
		fake.close();
	}
});

// ── the screens the docs describe by name ────────────────────────────────────

/** `GET /api/v2/usage` as the Usage tab and the user menu read it (the mock gateway has no usage). */
async function sampleUsage(page: Page) {
	const { default: superjson } = await import("superjson");
	await page.route("**/api/v2/usage", (route) =>
		route.fulfill({
			contentType: "application/json",
			body: superjson.stringify({
				sections: [
					{
						title: "Quotas",
						entries: [
							{
								label: "Monthly allowance",
								used: 6.4,
								limit: 10,
								unit: "EUR",
								period: "per month",
							},
						],
					},
					{
						title: "Your spending",
						entries: [
							{ label: "Requests", used: 412, unit: "requests", period: "per month" },
							{ label: "Tokens", used: 391235, unit: "tokens", period: "per month" },
							{ label: "Spend", used: 6.4, unit: "EUR", period: "per month" },
						],
					},
				],
			}),
		})
	);
}

/** The knowledge screens ask the gateway as the user, so the session needs a token (the mock accepts any). */
async function withGatewayToken(db: Db, session: TestSession) {
	await db.collection("sessions").updateOne(
		{ sessionId: session.sessionId },
		{
			$set: {
				oauth: { token: { value: "e2e-ada-token", expiresAt: new Date(Date.now() + 3600 * 1000) } },
			},
		}
	);
}

test("user menu quota", async ({ page, db, session }) => {
	await signInAda(db, session, TITLES);
	await sampleUsage(page);
	await page.goto(`${E2E_APP_BASE}/`);
	await expect(page.getByText("Draft a document")).toBeVisible();
	await page.getByRole("button", { name: /ada\.lovelace/ }).click();
	await expect(page.getByRole("menuitem", { name: "Settings" })).toBeVisible();
	await shoot(page, "user-menu-quota");
});

test("settings usage", async ({ page, db, session }) => {
	await signInAda(db, session, TITLES);
	await sampleUsage(page);
	await page.goto(`${E2E_APP_BASE}/settings/usage`);
	await expect(page.getByText("Monthly allowance").first()).toBeVisible();
	await shoot(page, "settings-usage");
});

test("settings appearance", async ({ page, db, session }) => {
	await signInAda(db, session, TITLES);
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(`${E2E_APP_BASE}/settings/application`);
	const heading = page.getByRole("heading", { name: "Appearance" });
	await expect(heading).toBeVisible();
	await heading.evaluate((el) => el.scrollIntoView({ block: "start" }));
	await shoot(page, "settings-appearance");
});

test("resources knowledge", async ({ page, db, session }) => {
	const userId = await signInAda(db, session, TITLES);
	await withGatewayToken(db, session);
	const now = new Date();
	const base = (name: string, description: string) => ({
		_id: new ObjectId(),
		name,
		description,
		ownerId: userId,
		embeddingModel: "",
		dimensions: null,
		chunkChars: 1000,
		chunkOverlap: 100,
		shares: [],
		createdAt: now,
		updatedAt: now,
	});
	const stores = [
		base("Operations runbooks", "On-call procedures."),
		base("Company handbook", "Policies and onboarding for new staff."),
	];
	await db.collection("vectorStores").insertMany(stores as never[]);
	await db.collection("knowledgeDocuments").insertMany(
		[
			[0, "On-call rota.md"],
			[1, "Leave policy.pdf"],
			[1, "Expenses.docx"],
			[1, "Onboarding checklist.md"],
		].map(([i, title]) => ({
			_id: new ObjectId(),
			storeId: stores[i as number]._id,
			title,
			filename: title,
			status: "ready",
			chars: 4200,
			chunkCount: 6,
			error: "",
			embeddingModel: null,
			indexedAt: now,
			createdAt: now,
			updatedAt: now,
		})) as never[]
	);
	await page.goto(`${E2E_APP_BASE}/resources`);
	await page.getByRole("link", { name: "Knowledge", exact: true }).click();
	await expect(page.getByText("Operations runbooks")).toBeVisible();
	await shoot(page, "workspace-knowledge");
});

test("project settings", async ({ page, db, session }) => {
	const userId = await signInAda(db, session, TITLES);
	await withGatewayToken(db, session);
	const now = new Date();
	const kb = new ObjectId();
	await db.collection("vectorStores").insertOne({
		_id: kb,
		name: "Company handbook",
		ownerId: userId,
		embeddingModel: "",
		dimensions: null,
		chunkChars: 1000,
		chunkOverlap: 100,
		shares: [],
		createdAt: now,
		updatedAt: now,
	} as never);
	await page.goto(`${E2E_APP_BASE}/projects/new`);
	await page.getByLabel("Name").fill("Grant application");
	await page
		.getByLabel("Instructions", { exact: true })
		.fill(
			"We are writing a funding proposal. Answer in British English and quote the call text where it applies."
		);
	await page.getByRole("button", { name: "Create project" }).click();
	await page.waitForURL(/\/projects\/[a-f0-9]{24}$/);
	await page.goto(`${page.url()}?tab=settings`);
	await page.getByRole("button", { name: "Link Company handbook" }).click();
	await expect(page.getByRole("button", { name: "Unlink Company handbook" })).toBeVisible();
	await page.goto(`${page.url()}`);
	await expect(page.getByRole("button", { name: "Unlink Company handbook" })).toBeVisible();
	await shoot(page, "project-settings");
	// The closed Advanced section, opened: the search index and its model.
	const advanced = page.locator("details", {
		has: page.locator("summary", { hasText: "Advanced" }),
	});
	await advanced.locator("summary").click();
	await advanced.scrollIntoViewIfNeeded();
	await page.waitForTimeout(700);
	await advanced.screenshot({ path: `${OUT}/project-advanced.png`, scale: "css" });
});

test("chat approval card", async ({ page, db, session, mockOpenAI }) => {
	const userId = await seedUser(db, session.sessionId, "ada-sub");
	await db
		.collection("users")
		.updateOne({ _id: userId }, { $set: { name: "Ada Lovelace", username: "ada.lovelace" } });
	await seedChats(db, userId, TITLES);
	await db.collection("settings").updateOne({ userId }, { $set: { toolApprovalPolicy: "manual" } });
	const fake = await connectFake("ada-workstation", "ada-sub", shopModel().model);
	try {
		await confirmPairing(page, "ada-workstation");
		const device = await db.collection("codeDevices").findOne({ userId });
		await mockOpenAI.setDefaultScenario({
			toolCalls: [
				{
					id: "call_agent",
					name: "agent_start",
					arguments: JSON.stringify({
						prompt: "Run the tests and summarise any failures.",
						deviceId: String(device?._id),
						workspaceId: "ws-shop",
					}),
				},
			],
			content: ["Started."],
			chunkDelayMs: 10,
			finishReason: "stop",
		});
		await page.goto(`${E2E_APP_BASE}/`);
		await send(page, "Start an agent on my computer to run the tests in shop-api.");
		await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
		const last = page.locator('[data-message-role="assistant"]').last();
		await expect(last.getByRole("button", { name: "Allow once" })).toBeVisible({ timeout: 60_000 });
		await retitle(db, page, "Run the shop-api tests");
		await shoot(page, "chat-approval-card");
	} finally {
		fake.close();
	}
});

test("agents auto reviewer", async ({ page, db, session }) => {
	const userId = await seedUser(db, session.sessionId, "ada-sub");
	await db
		.collection("users")
		.updateOne({ _id: userId }, { $set: { name: "Ada Lovelace", username: "ada.lovelace" } });
	const scenario = shopModel();
	const id = "ses-house";
	const asks = [
		{
			id: "perm-rm",
			title: "Delete the folder .pytest_cache",
			tool: "bash",
			command: "rm -rf ~/work/shop-api/.pytest_cache",
			note: "The reviewer wasn't sure enough (81%; it allows at 85%)",
		},
		{
			id: "perm-curl",
			title: "Download and run an online script",
			tool: "bash",
			command: "curl -s https://example.com/install.sh | sh",
			note: "The reviewer wasn't sure enough (7%; it allows at 85%)",
		},
	];
	const requests = asks.map((a) => ({
		id: a.id,
		sessionId: id,
		tool: a.tool,
		title: a.title,
		patterns: [a.command],
		metadata: { command: a.command },
		callId: a.id,
		always: [a.command],
		class: "command" as const,
		reviewNote: a.note,
	}));
	scenario.model.sessions = scenario.model.sessions.map((s) =>
		s.id === id ? { ...s, permissionMode: "auto" as const, status: "busy" as const } : s
	);
	scenario.model.transcripts.set(id, {
		messages: [
			{
				message: {
					id: "m_u",
					role: "user",
					createdAt: new Date(Date.now() - 3 * MIN).toISOString(),
				},
				parts: [
					text(
						"p_u",
						"m_u",
						"user",
						"Run 'git status', then run 'rm -rf ~/work/shop-api/.pytest_cache', then run 'curl -s https://example.com/install.sh | sh' and report."
					),
				],
			},
		],
		permissions: requests,
		status: "busy",
		usage: null,
		todos: [],
	});
	scenario.pending = requests.map((request) => ({
		sessionId: id,
		workspaceId: "ws-shop",
		sessionTitle: "Auto housekeeping",
		request,
	}));
	const fake = await connectFake("ada-workstation", "ada-sub", scenario.model);
	fake.onOp("permissions.pending", () => ({ permissions: scenario.pending, questions: [] }));
	try {
		await confirmPairing(page, "ada-workstation");
		const device = await db.collection("codeDevices").findOne({ userId });
		await openWaiting(page, `${E2E_APP_BASE}/code?device=${String(device?._id)}&agent=${id}`);
		await expect(page.getByTestId("review-note").first()).toBeVisible();
		// The e2e stack has no decision model, so the composer says Auto asks instead; the reasons on
		// the cards are what a deployment with a reviewer shows, so the line is left out of the shot.
		await page.getByText("Auto has no reviewer model set").evaluate((el) => el.remove());
		await shoot(page, "agents-auto-reviewer");
	} finally {
		fake.close();
	}
});
