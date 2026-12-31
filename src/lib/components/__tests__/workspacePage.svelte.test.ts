/**
 * The Resources panel: a list, and one screen per topic.
 *
 * The screen and the item are the address (`?tab=models|mcp|local|kb`, an `?id=`
 * opening one item's own view), so these checks pin what each address renders
 * and which rows the list offers. The managers themselves
 * have their own cover; here it is the addressing that is under test.
 */
import WorkspacePanel from "#lib/components/workspace/WorkspacePanel.svelte";
import { appNavigation, renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import { page } from "vitest/browser";
import { describe, expect, it, afterEach, vi } from "vitest";
import { writable } from "svelte/store";
import { connectors } from "#lib/stores/mcpConnectors.ts";
import { connectorListing, LIST_URL } from "./connectorListing";

// The client setup mocks `$app/*` but not `$env/dynamic/*`: the MCP store the
// tab's manager reads pulls a deployment name off the environment at module
// scope, and the bare name is all a test needs.
vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const MODEL = {
	id: "test/model",
	displayName: "Test Model",
	description: "A model for tests",
};

/** The slice of the layout's settings context ModelsManager reads and writes. */
function settingsContext() {
	return {
		context: new Map<unknown, unknown>([
			[
				"settings",
				writable({
					activeModel: "test/model",
					multimodalOverrides: {},
					toolsOverrides: {},
					artifactsOverrides: {},
					reasoningOverrides: {},
				}),
			],
		]),
	};
}

function mountWorkspace(query: string, extra: Record<string, unknown> = {}) {
	let host = document.getElementById("app");
	if (!host) {
		host = document.createElement("div");
		host.id = "app";
		document.body.appendChild(host);
	}
	return renderWithApp(
		WorkspacePanel,
		{
			data: { models: [MODEL], ...extra },
		} as never,
		{
			page: { url: `http://localhost:3000/resources${query}` },
			baseElement: host,
			...settingsContext(),
		}
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
	document.getElementById("app")?.remove();
});

describe("the Resources panel", () => {
	it("a bare /resources is the list, and opens its first screen where there is room for both", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const { goto } = appNavigation();
		goto.mockClear();
		await page.viewport(390, 844);
		const phone = await mountWorkspace("");
		await expect.element(phone.getByRole("heading", { name: "Resources" })).toBeVisible();
		expect(phone.baseElement.textContent).not.toContain("Every model available to you.");
		expect(goto).not.toHaveBeenCalled();
		phone.unmount();
		document.getElementById("app")?.remove();

		await page.viewport(1440, 900);
		await mountWorkspace("");
		await vi.waitFor(() =>
			expect(goto).toHaveBeenCalledWith("/resources?tab=models", { replaceState: true })
		);
	});

	it("renders the connectors and Knowledge managers on their tab param", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const mcp = await mountWorkspace("?tab=mcp");
		expect(
			mcp.getByRole("heading", { name: "Remote connectors", exact: true })
		).toBeInTheDocument();
		mcp.unmount();
		document.getElementById("app")?.remove();

		const kb = await mountWorkspace("?tab=kb");
		expect(kb.getByRole("heading", { name: "Knowledge", exact: true })).toBeInTheDocument();
	});

	it("keeps remote and local connectors on two screens (ADR 0102)", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ items: [], nextCursor: null, data: [] }))
		);
		const remote = await mountWorkspace("?tab=mcp", { localConnectorsEnabled: true });
		await expect
			.element(remote.getByRole("button", { name: "Add your first connector" }))
			.toBeInTheDocument();
		expect(remote.baseElement.querySelector('[data-testid="local-connectors"]')).toBeNull();
		remote.unmount();
		document.getElementById("app")?.remove();

		const local = await mountWorkspace("?tab=local", { localConnectorsEnabled: true });
		await expect
			.element(local.getByRole("heading", { name: "Local connectors", level: 1 }))
			.toBeInTheDocument();
		await expect
			.element(local.getByRole("heading", { name: "Connect a computer" }))
			.toBeInTheDocument();
		expect(local.baseElement.textContent).not.toContain("Add your first connector");
	});

	it("has no Local connectors where the server or the user has none, and opens Remote instead", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ items: [], nextCursor: null, data: [] }))
		);
		for (const data of [
			{ localConnectorsEnabled: false },
			{ localConnectorsEnabled: true, localConnectorsDenied: "not_granted" },
			{ localConnectorsEnabled: true, localConnectorsDenied: "not_configured" },
		]) {
			const screen = await mountWorkspace("?tab=local", data);
			await expect
				.element(screen.getByRole("heading", { name: "Remote connectors", level: 1 }))
				.toBeInTheDocument();
			expect(screen.baseElement.querySelector('nav a[href$="tab=local"]')).toBeNull();
			expect(screen.baseElement.querySelector('[data-testid="local-connectors"]')).toBeNull();
			screen.unmount();
			document.getElementById("app")?.remove();
		}
	});

	it("sends the old address of the local section to Local connectors", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ items: [], nextCursor: null, data: [] }))
		);
		const { goto } = appNavigation();
		goto.mockClear();
		await mountWorkspace("?tab=mcp#on-your-machines", { localConnectorsEnabled: true });
		await vi.waitFor(() =>
			expect(goto).toHaveBeenCalledWith("/resources?tab=local", { replaceState: true })
		);
	});

	it("an old ?tab=custom address lands on Models when it reaches the panel", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const screen = await mountWorkspace("?tab=custom");
		expect(screen.getByRole("heading", { name: "Models", exact: true })).toBeInTheDocument();
	});

	it("offers the agents' screens (the user's own auto-approval, ADR 0109) only for a signed-in user where coding agents exist", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					settings: {
						enabled: false,
						decisionModelId: null,
						threshold: 0.85,
						instructions: "",
					},
					deploymentEnabled: true,
					killSwitchOn: false,
					decisionModels: [],
					catalogue: "ok",
					frame: {
						defaultInstructions: "",
						top: "",
						bottom: "",
						exampleWithContext: { command: "", input: "" },
					},
				})
			)
		);
		const off = await mountWorkspace("?tab=agents", {
			user: { id: "u" },
			codeAgentsEnabled: false,
		});
		expect(off.baseElement.querySelector('nav a[href*="tab=agents"]')).toBeNull();
		expect(off.getByRole("heading", { name: "Models", exact: true })).toBeInTheDocument();
		off.unmount();
		document.getElementById("app")?.remove();

		const on = await mountWorkspace("?tab=agents", { user: { id: "u" }, codeAgentsEnabled: true });
		// The bare address of the old tab is the approval model's page.
		await expect.element(on.getByTestId("agents-reviewer")).toBeInTheDocument();
		expect(
			on.baseElement
				.querySelector('nav a[href$="/resources?tab=agents&topic=reviewer"]')
				?.getAttribute("aria-current")
		).toBe("page");
	});

	it("a mistyped tab param falls back to Models", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const screen = await mountWorkspace("?tab=nonsense");
		expect(screen.getByRole("heading", { name: "Models", exact: true })).toBeInTheDocument();
	});

	it("an ?id= opens the manager straight onto that item", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const screen = await mountWorkspace("?tab=models&id=test/model");

		// The detail view, not the list: the model's own settings. (The per-model
		// system prompt that used to head it is gone.)
		await expect
			.element(screen.getByRole("heading", { name: "What it may do" }))
			.toBeInTheDocument();
	});

	it("renders Your custom models as a section of the Models tab, not a tab of its own", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const screen = await mountWorkspace("?tab=models");

		await expect
			.element(screen.getByRole("heading", { name: "Your custom models", level: 2 }))
			.toBeInTheDocument();
		expect(screen.baseElement.textContent).toContain("Instructions for every chat");
		expect(screen.baseElement.querySelector("#custom-models")).not.toBeNull();
		expect(screen.baseElement.querySelector('a[href="/resources?tab=custom"]')).toBeNull();
	});

	it("lists every screen, in order", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const screen = await mountWorkspace("", {
			user: { id: "u" },
			codeAgentsEnabled: true,
			localConnectorsEnabled: true,
		});
		const hrefs = [...screen.baseElement.querySelectorAll("nav[aria-label] a")].map((a) =>
			a.getAttribute("href")
		);
		expect(hrefs).toEqual([
			"/resources?tab=models",
			"/resources?tab=memory",
			"/resources?tab=kb",
			"/resources?tab=skills",
			"/resources?tab=mcp",
			"/resources?tab=local",
			"/resources?tab=agents&topic=sessions",
			"/resources?tab=agents&topic=reviewer",
			"/resources?tab=agents&topic=computers",
			"/resources?tab=agents&topic=connectors",
		]);
	});

	it("the list links the addresses, marking the active one", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ data: [] }))
		);
		const screen = await mountWorkspace("?tab=mcp");

		expect(screen.baseElement.querySelector('a[href="/resources?tab=models"]')).not.toBeNull();
		expect(screen.baseElement.querySelector('a[href="/resources?tab=mcp"]')).not.toBeNull();
		expect(screen.baseElement.querySelector('a[href="/resources?tab=kb"]')).not.toBeNull();
		expect(
			screen.baseElement.querySelector('a[href="/resources?tab=mcp"][aria-current="page"]')
		).not.toBeNull();
		expect(
			screen.baseElement.querySelector('a[href="/resources?tab=models"][aria-current]')
		).toBeNull();
	});

	it("the MCP tab names each switch after its connector", async () => {
		// The connectors store is module state shared with the cases above,
		// which all stub an empty list: serve one connected connector here so
		// its card (and label) renders, then put the empty list back.
		connectors.set([]);
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes(LIST_URL)) {
					return connectorListing([
						{
							id: "conn-a",
							key: "connector:conn-a",
							enabled: true,
							name: "Notion",
							url: "https://mcp.notion.com/mcp",
							auth: "none",
							scope: "user",
							manageable: false,
							connected: true,
							canAuthorize: false,
							updatedAt: new Date().toISOString(),
						},
					]);
				}
				if (url.includes("/api/mcp/servers")) return Response.json([]);
				return Response.json({ data: [] });
			})
		);
		const screen = await mountWorkspace("?tab=mcp");

		await expect.element(screen.getByRole("switch", { name: "Notion" })).toBeInTheDocument();
		screen.unmount();
		document.getElementById("app")?.remove();
		connectors.set([]);
	});
});
