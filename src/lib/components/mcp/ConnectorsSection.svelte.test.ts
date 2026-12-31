/**
 * The MCP overlay's two connector lists, and what each row may do (ADR 0064).
 *
 * Deployment connectors — somebody else's decision, offered to everybody —
 * sit in their own section, and their rows carry no Remove button whoever is
 * looking. The server refuses such a delete too (`mcp-connector-delete`),
 * but the button not being there is what stops the mistake rather than an
 * error after it; an administrator removes deployment connectors from the
 * admin screen, whose Remove names `?scope=deployment`.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { page } from "vitest/browser";

import ConnectorsSection from "./ConnectorsSection.svelte";
import MCPServerManager from "./MCPServerManager.svelte";
import { resetAppResume } from "#lib/utils/appResume.ts";
import type { McpConnectorView } from "#lib/types/McpConnector.ts";
import { connectors } from "#lib/stores/mcpConnectors.ts";
import { allMcpServers } from "#lib/stores/mcpServers.ts";
import type { MCPServer } from "#lib/types/Tool.ts";
import { renderWithApp, unmountRendered } from "../__tests__/renderWithApp";
import { setPage } from "../__tests__/appMocks";
import { openRow } from "#lib/components/__tests__/openRow.ts";
import { openConnector } from "#lib/settings/openConnector.svelte.ts";
import { connectorListing, LIST_URL } from "../__tests__/connectorListing";

// The client setup mocks `$app/*` but not `$env/dynamic/*`: the store behind
// this component reads a deployment name off the environment at module scope,
// and the bare name is all a test needs.
vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

// The open connector is module state and outlives a mount.
beforeEach(() => openConnector.close());

function connector(overrides: Partial<McpConnectorView> & { id: string }): McpConnectorView {
	return {
		key: `connector:${overrides.id}`,
		enabled: true,
		name: `Server ${overrides.id}`,
		url: `https://${overrides.id}.test/mcp`,
		auth: "none",
		scope: "user",
		manageable: true,
		connected: true,
		canAuthorize: false,
		updatedAt: new Date().toISOString(),
		...overrides,
	};
}

const MINE = () => connector({ id: "c-mine", name: "Mine" });
const SHARED = (manageable: boolean) =>
	connector({
		id: "c-shared",
		name: "Shared",
		auth: "oauth",
		scope: "deployment",
		manageable,
		connected: false,
		canAuthorize: true,
	});

/** Serve the connector list this render should see, and record anything else. */
function stubApi(
	list: McpConnectorView[],
	seen: { method: string; url: string; body?: unknown }[] = [],
	switchStatus = 200
) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			if (url.includes(LIST_URL) && method === "GET") {
				return connectorListing(list);
			}
			// The base servers are a list too, which Refresh reads.
			if (url.includes("mcp/servers") && method === "GET") return Response.json([]);
			seen.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
			if (url.includes("/api/v3/connectors")) {
				return Response.json(
					switchStatus === 200
						? {}
						: { code: "conflict", detail: "Your administrator keeps this on." },
					{ status: switchStatus }
				);
			}
			return Response.json({});
		})
	);
}

/** The buttons of the open connector's screen, named by their text. */
function screenButtons(baseElement: HTMLElement): (string | undefined)[] {
	const screen = baseElement.querySelector('[data-testid="connector-screen"]');
	expect(screen).not.toBeNull();
	return [...(screen?.querySelectorAll("button") ?? [])].map((button) =>
		button.textContent?.trim()
	);
}

/** One mount. The `as never` is `renderWithApp`'s generic failing to see a
 * runes component's props — the shape is right, the inference is not. */
function mount() {
	return renderWithApp(ConnectorsSection, { onclose: () => {} } as never);
}

describe("ConnectorsSection", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		// The store is module state and survives the mount: without this, a
		// heading the previous render left behind satisfies the next test's
		// retrying assertion while the list it reads is still the old one.
		connectors.set([]);
		allMcpServers.set([]);
	});

	it("lists an administrator's connectors apart from the person's own", async () => {
		stubApi([MINE(), SHARED(false)]);
		const screen = await mount();

		await expect
			.element(screen.getByText("Your connectors (1)", { exact: true }))
			.toBeInTheDocument();
		await expect
			.element(screen.getByText("Built-in connectors (1)", { exact: true }))
			.toBeInTheDocument();
		await expect.element(screen.getByText("Mine", { exact: true })).toBeInTheDocument();
		await expect.element(screen.getByText("Shared", { exact: true })).toBeInTheDocument();
	});

	it("offers Remove on the person's own row and nowhere else", async () => {
		stubApi([MINE(), SHARED(false)]);
		const screen = await mount();

		await expect
			.element(screen.getByText("Your connectors (1)", { exact: true }))
			.toBeInTheDocument();

		const removes = () =>
			[...screen.baseElement.querySelectorAll("button")].filter((button) =>
				button.textContent?.includes("Remove")
			);
		expect(removes()).toHaveLength(0);
		await openRow("Mine");
		expect(removes()).toHaveLength(1);
		openConnector.close();
		// The deployment row is not anybody's to delete from here.
		await openRow("Shared");
		expect(removes()).toHaveLength(0);
	});

	it("removes the person's own connector with the overlay's plain delete", async () => {
		const seen: { method: string; url: string }[] = [];
		stubApi([MINE()], seen);
		vi.stubGlobal("confirm", () => true);
		const screen = await mount();

		await expect
			.element(screen.getByText("Your connectors (1)", { exact: true }))
			.toBeInTheDocument();
		await openRow("Mine");
		const remove = [...screen.baseElement.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Remove")
		);
		expect(remove).not.toBeUndefined();
		remove?.click();

		await vi.waitFor(() => expect(seen.some((call) => call.method === "DELETE")).toBe(true));
		// The overlay's delete names the connector and nothing else. Naming
		// the `deployment` scope is the admin screen's sentence, and without
		// it the server refuses a deployment row whoever sends it.
		expect(seen.map((call) => call.url)).toEqual(["/api/v3/connectors?id=connector%3Ac-mine"]);
	});

	it("shows an administrator a deployment connector read-only here: no Edit, Check or Remove", async () => {
		// The server says `manageable: false` in Resources even for an administrator
		// (it is true only in the admin listing), and the row listens.
		stubApi([MINE(), SHARED(false)]);
		const screen = await mount();

		await expect
			.element(screen.getByText("Built-in connectors (1)", { exact: true }))
			.toBeInTheDocument();
		await openRow("Shared");
		const names = screenButtons(screen.baseElement);
		expect(names).not.toContain("Edit");
		expect(names).not.toContain("Check");
		expect(names.some((name) => name?.includes("Remove"))).toBe(false);
	});

	it("hides the changing buttons from a deployment row its reader may only use", async () => {
		stubApi([SHARED(false)]);
		const screen = await mount();

		await expect
			.element(screen.getByText("Built-in connectors (1)", { exact: true }))
			.toBeInTheDocument();
		await openRow("Shared");
		const names = screenButtons(screen.baseElement);
		// These were buttons whose requests the server was already refusing;
		// `manageable` is the server saying so, and the row finally listens.
		expect(names).not.toContain("Edit");
		expect(names).not.toContain("Check");
		// Using it is still theirs: the switch and the sign-in stay.
		expect(names).toContain("Sign in");
		expect(names.some((name) => name?.includes("Remove"))).toBe(false);
	});
});

describe("ConnectorsSection: adding a token to a connector the probe could not work out", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
	});

	it("says next to the name field that a name is taken, and which connector is left out (C169)", async () => {
		const mine = connector({ id: "c-dup", name: "Notion", nameClash: true });
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const method = init?.method ?? "GET";
				if (String(input).includes(LIST_URL) && method === "GET") {
					return connectorListing([mine]);
				}
				return Response.json(
					{ code: "conflict", detail: "taken", fields: ["body.name"] },
					{ status: 409 }
				);
			})
		);
		const screen = await mount();
		await openRow("Notion");

		await expect.element(screen.getByTestId("name-clash")).toBeInTheDocument();
		await expect
			.element(screen.getByTestId("name-clash"))
			.toMatchTextContent("Same name as another connector: rename it");

		[...screen.baseElement.querySelectorAll("button")]
			.find((button) => button.textContent?.trim() === "Edit")
			?.click();
		const field = await vi.waitFor(() => {
			const input = screen.baseElement.querySelector<HTMLInputElement>("form input[required]");
			expect(input).not.toBeNull();
			return input as HTMLInputElement;
		});
		field.value = "Docs";
		field.dispatchEvent(new Event("input", { bubbles: true }));
		[...screen.baseElement.querySelectorAll("button")]
			.find((button) => button.textContent?.trim() === "Save changes")
			?.click();

		await expect
			.element(screen.getByTestId("name-error"))
			.toMatchTextContent('A connector named "Docs" already exists. Choose another name.');
	});

	it("offers a token field on a no-auth connector and sends what is typed", async () => {
		// What auto mode leaves behind for a server that answered a bare 401:
		// no sign-in, and a row error telling the person to add a token.
		const jmcp = connector({
			id: "c-jmcp",
			name: "jmcp",
			auth: "none",
			lastError: "it asks for authentication but offers no OAuth sign-in",
		});
		const updates: Record<string, unknown>[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const method = init?.method ?? "GET";
				if (String(input).includes(LIST_URL) && method === "GET") {
					return connectorListing([jmcp]);
				}
				updates.push(JSON.parse(String(init?.body ?? "{}")));
				return Response.json({});
			})
		);
		const screen = await mount();

		await openRow("jmcp");
		const edit = [...screen.baseElement.querySelectorAll("button")].find(
			(button) => button.textContent?.trim() === "Edit"
		);
		edit?.click();

		const token = await vi.waitFor(() => {
			const field = screen.baseElement.querySelector<HTMLInputElement>('input[type="password"]');
			expect(field).not.toBeNull();
			return field as HTMLInputElement;
		});
		// Nothing stored yet, so there is nothing to remove.
		expect(screen.baseElement.textContent).not.toContain("Remove the saved access key");

		token.value = "secret-token";
		token.dispatchEvent(new Event("input", { bubbles: true }));
		const save = [...screen.baseElement.querySelectorAll("button")].find(
			(button) => button.textContent?.trim() === "Save changes"
		);
		save?.click();

		await vi.waitFor(() => expect(updates).toHaveLength(1));
		expect(updates[0]).toMatchObject({
			id: "connector:c-jmcp",
			auth: { type: "key", key: "secret-token" },
		});
	});
});

describe("ConnectorsSection: what a refused add says", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
	});

	/** Fill the add form and send it to a server that refuses with `problem`. */
	async function refusedWith(problem: Record<string, unknown>, status: number) {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
				(init?.method ?? "GET") === "GET"
					? connectorListing([])
					: Response.json(problem, { status })
			)
		);
		const screen = await mount();
		await screen.getByRole("button", { name: "Add your first connector" }).click();
		await screen.getByRole("textbox", { name: "Name" }).fill("Docs");
		await screen.getByRole("textbox", { name: "URL" }).fill("nowhere");
		await screen.getByRole("button", { name: "Add connector", exact: true }).click();
		return screen;
	}

	it("shows the server's sentence", async () => {
		const screen = await refusedWith(
			{ code: "invalid_request", detail: "Must be served over HTTPS.", fields: ["body.url"] },
			400
		);
		await expect.element(screen.getByText("Must be served over HTTPS.")).toBeInTheDocument();
	});

	it("names the field of a request the contract refused", async () => {
		const screen = await refusedWith(
			{
				code: "invalid_request",
				detail: "The request does not match the contract.",
				fields: ["body.url"],
			},
			400
		);
		await expect.element(screen.getByText("Check this field: URL.")).toBeInTheDocument();
	});

	it("words a failure that is not Cerea's with its status", async () => {
		const screen = await refusedWith({}, 502);
		await expect
			.element(screen.getByText("Something went wrong (502). Try again."))
			.toBeInTheDocument();
	});
});

describe("ConnectorsSection: connectors on the person's computers", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
	});

	it("does not list them: each one is drawn under its computer in the Connectors tab", async () => {
		stubApi([
			MINE(),
			connector({
				id: "local:dev1:notes",
				name: "notes · on laptop",
				url: "",
				manageable: false,
				local: {
					deviceId: "dev1",
					machineName: "laptop",
					server: "notes",
					transport: "stdio",
					state: "ready",
				},
			}),
		]);
		const screen = await mount();
		await expect
			.element(screen.getByText("Your connectors (1)", { exact: true }))
			.toBeInTheDocument();
		expect(screen.baseElement.querySelector('[data-testid="local-connector"]')).toBeNull();
		expect(screen.baseElement.textContent).not.toContain("On your computers");
	});
});

describe("ConnectorsSection: rows on a phone, and a connector's own screen", () => {
	/** List endpoint plus a computer's connector detail, answering by connector id. */
	function stub(
		list: McpConnectorView[],
		tools: (id: string) => Response = () => Response.json({ tools: [] })
	) {
		const asked: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/v3/connectors/detail")) {
					const id = new URL(url, "http://x").searchParams.get("id") ?? "";
					asked.push(id);
					return tools(id);
				}
				if (url.includes(LIST_URL)) return connectorListing(list);
				return Response.json({});
			})
		);
		return asked;
	}

	beforeEach(async () => {
		connectors.set([]);
		await page.viewport(390, 800);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
	});

	it("shows a remote connector's last-checked tools", async () => {
		stub([
			connector({
				id: "c1",
				name: "Remote one",
				tools: [{ name: "lookup", description: "Look it up" }],
			}),
		]);
		const screen = await mount();
		await screen.getByRole("button", { name: "Remote one" }).click();
		await expect.element(page.getByTestId("connector-screen")).toMatchTextContent("lookup");
	});

	it("groups the .env servers and the administrator's connectors in one list, by name", async () => {
		const env = (name: string): MCPServer => ({
			id: `base-${name}`,
			name,
			url: `https://${name}.test/mcp`,
			type: "base",
		});
		allMcpServers.set([env("osm"), env("search")]);
		stubApi([MINE(), SHARED(false)]);
		const screen = await mount();

		await expect
			.element(screen.getByText("Built-in connectors (3)", { exact: true }))
			.toBeInTheDocument();
		// No separate "Base Servers" group any more.
		expect(screen.baseElement.textContent).not.toContain("Base Servers");
		const section = screen.baseElement.querySelector('[data-testid="provided-section"]');
		const rows = [...(section?.querySelectorAll('[data-testid="connector-row"]') ?? [])];
		const nameOf = (row: Element) =>
			row.querySelector('[data-testid="row-name"]')?.textContent?.trim();
		expect(rows.map(nameOf)).toEqual(["osm", "search", "Shared"]);
		// Alike: every row leads with an icon and says on one line what it is, or where.
		for (const row of rows) {
			expect(row.querySelector("img"), row.textContent ?? "").not.toBeNull();
			const line = row.querySelector('[data-testid="row-detail"]') as HTMLElement;
			expect(getComputedStyle(line).textOverflow).toBe("ellipsis");
		}
		// The person's own connector stays out of the group.
		expect(section?.textContent).not.toContain("Mine");
		// The `.env` connector has its own Check; an administrator's is checked in Admin.
		await openRow("osm");
		expect(screenButtons(screen.baseElement)).toContain("Check");
		openConnector.close();
		await openRow("Shared");
		expect(screenButtons(screen.baseElement)).not.toContain("Check");
	});
});

describe("ConnectorsSection: what every connector says about its tools", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
	});

	const tools = [
		{ name: "geocode", description: "Find a place" },
		{ name: "route", description: "Plan a route" },
	];

	it("gives a .env connector and an administrator's one the same tool count and list", async () => {
		allMcpServers.set([
			{
				id: "base-osm",
				name: "OpenStreetMap",
				url: "https://osm.test/mcp",
				type: "base",
				status: "connected",
				tools: tools.map((t) => ({ ...t, inputSchema: {} })),
			} as MCPServer,
		]);
		stubApi([
			connector({
				id: "c-geo",
				name: "Find locations",
				scope: "deployment",
				manageable: false,
				tools,
				checkedAt: new Date().toISOString(),
			}),
		]);
		const screen = await mount();
		await expect
			.element(screen.getByText("Built-in connectors (2)", { exact: true }))
			.toBeInTheDocument();

		const factsOf = (name: string) =>
			[...screen.baseElement.querySelectorAll('[data-testid="connector-row"]')]
				.find((row) => row.querySelector('[data-testid="row-name"]')?.textContent?.trim() === name)
				?.querySelector('[data-testid="row-facts"]')
				?.textContent?.trim();
		expect(factsOf("OpenStreetMap")).toBe("2 tools");
		expect(factsOf("Find locations")).toBe("2 tools");
		for (const name of ["OpenStreetMap", "Find locations"]) {
			await openRow(name);
			const opened = screen.baseElement.querySelector('[data-testid="connector-screen"]');
			expect(opened?.textContent, name).toContain("geocode");
			expect(opened?.textContent, name).toContain("Plan a route");
			openConnector.close();
		}
	});

	it("says 'Tools not checked yet', 'No tools found' or that listing failed, with the error", async () => {
		const deployment = { scope: "deployment" as const, manageable: false };
		stubApi([
			connector({ id: "c-new", name: "Unchecked", ...deployment }),
			connector({
				id: "c-empty",
				name: "Empty",
				...deployment,
				tools: [],
				checkedAt: "2026-10-27T10:00:00Z",
			}),
			connector({
				id: "c-bad",
				name: "Broken",
				...deployment,
				tools: [],
				checkedAt: "2026-10-27T10:00:00Z",
				lastError: "401 Unauthorized",
			}),
		]);
		const screen = await mount();
		await expect
			.element(screen.getByText("Built-in connectors (3)", { exact: true }))
			.toBeInTheDocument();
		const status = async (name: string) => {
			await openRow(name);
			const said = screen.baseElement.querySelector('[data-testid="connector-screen"]');
			const text = said?.querySelector('[data-testid="tools-status"]')?.textContent?.trim();
			const all = said?.textContent ?? "";
			openConnector.close();
			return { text, all };
		};
		expect((await status("Unchecked")).text).toBe("Tools not checked yet");
		expect((await status("Empty")).text).toBe("No tools found");
		const broken = await status("Broken");
		expect(broken.text).toBe("Could not list its tools");
		expect(broken.all).toContain("401 Unauthorized");
	});
});

describe("ConnectorsSection: switching connectors on and off (ADR 0104)", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
	});
	afterEach(() => vi.unstubAllGlobals());

	const provided = (extra: Partial<McpConnectorView> & { id: string }) =>
		connector({ scope: "deployment", manageable: false, auth: "none", mode: "on", ...extra });

	const theSwitch = (root: HTMLElement) =>
		root.querySelector<HTMLElement>('[role="switch"]') as HTMLElement;

	it("gives a connector the deployment has on a switch, and keeps the choice on the server", async () => {
		const seen: { method: string; url: string; body?: unknown }[] = [];
		stubApi([provided({ id: "maps", name: "Maps" })], seen);
		const screen = await mount();
		await expect.element(screen.getByText("Maps", { exact: true })).toBeInTheDocument();
		expect(theSwitch(screen.baseElement).getAttribute("aria-checked")).toBe("true");

		theSwitch(screen.baseElement).click();

		await vi.waitFor(() =>
			expect(seen).toContainEqual(
				expect.objectContaining({
					method: "PATCH",
					body: { id: "connector:maps", enabled: false },
				})
			)
		);
		await vi.waitFor(() =>
			expect(theSwitch(screen.baseElement).getAttribute("aria-checked")).toBe("false")
		);
	});

	it("shows a locked connector as on, with a lock and no switch", async () => {
		stubApi([provided({ id: "maps", name: "Maps", mode: "locked" })]);
		const screen = await mount();
		await expect.element(screen.getByText("Maps", { exact: true })).toBeInTheDocument();
		await expect.element(page.getByTestId("card-locked")).toMatchTextContent("Always on");
		expect(
			screen.baseElement.querySelector('[role="switch"][name="use-connector-maps"]')
		).toBeNull();
	});

	it("puts a switch back and says so when the server refuses it", async () => {
		stubApi([connector({ id: "mine", name: "Mine" })], [], 409);
		const screen = await mount();
		await expect.element(screen.getByText("Mine", { exact: true })).toBeInTheDocument();
		expect(theSwitch(screen.baseElement).getAttribute("aria-checked")).toBe("true");

		theSwitch(screen.baseElement).click();

		await expect.element(page.getByTestId("switch-error")).toBeInTheDocument();
		await vi.waitFor(() =>
			expect(theSwitch(screen.baseElement).getAttribute("aria-checked")).toBe("true")
		);
	});
});

describe("ConnectorsSection: a connector's own screen follows what happens to it", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
	});
	afterEach(() => vi.unstubAllGlobals());

	const field = (root: HTMLElement, selector: string) =>
		vi.waitFor(() => {
			const found = root.querySelector<HTMLInputElement>(selector);
			expect(found).not.toBeNull();
			return found as HTMLInputElement;
		});
	const type = (input: HTMLInputElement, value: string) => {
		input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true }));
	};

	it("says in the row of a .env server that its switch was refused", async () => {
		allMcpServers.set([
			{ id: "base-osm", key: "base:osm", name: "osm", url: "https://osm.test/mcp", type: "base" },
		]);
		stubApi([], [], 409);
		const screen = await mount();
		await screen.getByRole("switch", { name: "osm" }).click();
		await expect
			.element(screen.getByTestId("row-error"))
			.toMatchTextContent("Your administrator keeps this on.");
	});

	it("lists the tools a Check finds while it is open", async () => {
		stubApi([MINE()]);
		const screen = await mount();
		await openRow("Mine");
		await expect.element(screen.getByText("Use Check to see its tools.")).toBeInTheDocument();
		connectors.update((all) => all.map((c) => ({ ...c, tools: [{ name: "lookup" }] })));
		await expect.element(screen.getByText("lookup", { exact: true })).toBeInTheDocument();
	});

	it("does not offer one connector's discarded app details to another", async () => {
		const plain = (id: string) => connector({ id, name: id, auth: "oauth", connected: false });
		stubApi([plain("one"), plain("two")]);
		const screen = await mount();
		await openRow("one");
		await screen.getByRole("button", { name: "Add app details" }).click();
		type(await field(screen.baseElement, 'form input[placeholder="Client ID"]'), "mine");
		await vi.waitFor(() => expect(openConnector.dirty).toBe(true));
		openConnector.close();
		await openRow("two");
		await screen.getByRole("button", { name: "Add app details" }).click();
		const next = await field(screen.baseElement, 'form input[placeholder="Client ID"]');
		expect(next.value).toBe("");
		expect(openConnector.dirty).toBe(false);
	});

	it("counts any typed text as unsaved, the scopes too", async () => {
		stubApi([connector({ id: "o", name: "Oauth", auth: "oauth", scopes: ["a"] })]);
		const screen = await mount();
		await openRow("Oauth");
		await screen.getByRole("button", { name: "Edit" }).click();
		const scopes = await field(screen.baseElement, "form textarea");
		expect(openConnector.dirty).toBe(false);
		type(scopes, "a b");
		await vi.waitFor(() => expect(openConnector.dirty).toBe(true));
	});
});

describe("ConnectorsSection: what a failed sign-in callback says", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
	});

	it("says the sign-in was started by a different user on ?mcp=failed&mcpDetail=wrong-user", async () => {
		stubApi([MINE()]);
		setPage({ url: "/chat/?mcp=failed&mcpDetail=wrong-user" });
		const screen = await mount();

		await expect
			.element(
				screen.getByText(
					"This sign-in was started by a different Cerea user than the one signed in here. Sign in to Cerea in this browser as that user, then try again."
				)
			)
			.toBeInTheDocument();
	});

	it("does not repeat a sentence somebody put in the address", async () => {
		stubApi([MINE()]);
		setPage({
			url: "/chat/?mcp=failed&mcpDetail=Your+account+is+locked,+sign+in+at+evil.example",
		});
		const screen = await mount();

		await expect.element(screen.getByText("The sign-in did not complete.")).toBeInTheDocument();
		expect(screen.baseElement.textContent).not.toContain("evil.example");
	});

	it("says the person was signed out on ?mcp=failed&mcpDetail=no-session", async () => {
		stubApi([MINE()]);
		setPage({ url: "/chat/?mcp=failed&mcpDetail=no-session" });
		const screen = await mount();

		await expect
			.element(
				screen.getByText(
					"You were signed out of Cerea when the sign-in finished. Sign in to Cerea, then sign in to the connector again."
				)
			)
			.toBeInTheDocument();
	});
});

describe("ConnectorsSection: what each action sends", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
		setPage({ url: "/chat/resources" });
	});
	afterEach(() => vi.unstubAllGlobals());

	type Call = { method: string; url: string; body?: unknown };

	async function shown(view: McpConnectorView, answer: () => Response = () => Response.json({})) {
		const calls: Call[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				if (method === "GET") return connectorListing([view]);
				calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
				return answer();
			})
		);
		const screen = await mount();
		await openRow(view.name);
		return { screen, calls };
	}

	const button = (root: HTMLElement, text: string) =>
		[...root.querySelectorAll("button")].find(
			(b) => b.textContent?.trim() === text
		) as HTMLButtonElement;
	/** Once it is drawn as usable: a click on a disabled button does nothing. */
	const press = async (root: HTMLElement, text: string) => {
		await vi.waitFor(() => expect(button(root, text)?.disabled).toBe(false));
		button(root, text).click();
	};
	const type = (field: Element | null, value: string) => {
		const input = field as HTMLInputElement;
		input.value = value;
		input.dispatchEvent(new Event("input", { bubbles: true }));
	};
	const found = (root: HTMLElement, selector: string) =>
		vi.waitFor(() => {
			const element = root.querySelector(selector);
			expect(element).not.toBeNull();
			return element as HTMLElement;
		});
	const sent = async (calls: Call[]) => {
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		return calls[0];
	};

	const oauth = (extra: Partial<McpConnectorView> = {}) =>
		connector({ id: "o", name: "Oauth", auth: "oauth", ...extra });
	const post = (path: string, body: object) => ({
		method: "POST",
		url: `/api/v3/connectors/${path}`,
		body,
	});
	const patch = (body: object) => ({ method: "PATCH", url: "/api/v3/connectors", body });

	it("sign in: the page to come back to", async () => {
		const { screen, calls } = await shown(oauth({ connected: false, canAuthorize: true }), () =>
			Response.json({ authorizeUrl: "#consent" })
		);
		await press(screen.baseElement, "Sign in");
		expect(await sent(calls)).toEqual(
			post("sign-in", { id: "connector:o", next: "/chat/resources?tab=mcp" })
		);
	});

	it("check and disconnect", async () => {
		const { screen, calls } = await shown(oauth());
		await press(screen.baseElement, "Check");
		await sent(calls);
		await press(screen.baseElement, "Disconnect");
		await vi.waitFor(() => expect(calls).toHaveLength(2));
		expect(calls).toEqual([
			post("check", { id: "connector:o" }),
			post("sign-out", { id: "connector:o" }),
		]);
	});

	it("edit: the changed scopes, and no unchanged address", async () => {
		const { screen, calls } = await shown(oauth({ scopes: ["a"] }));
		await press(screen.baseElement, "Edit");
		type(await found(screen.baseElement, "form textarea"), "a b");
		await press(screen.baseElement, "Save changes");
		expect(await sent(calls)).toEqual(
			patch({ id: "connector:o", name: "Oauth", scopes: ["a", "b"] })
		);
	});

	it("edit: a changed address, and removing the saved key", async () => {
		const { screen, calls } = await shown(connector({ id: "k", name: "Keyed", auth: "token" }));
		await press(screen.baseElement, "Edit");
		type(await found(screen.baseElement, 'form input[type="url"]'), "https://new.test/mcp");
		const remove = [...screen.baseElement.querySelectorAll("label")].find((label) =>
			label.textContent?.includes("Remove the saved access key")
		);
		remove?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
		await press(screen.baseElement, "Save changes");
		expect(await sent(calls)).toEqual(
			patch({
				id: "connector:k",
				name: "Keyed",
				url: "https://new.test/mcp",
				auth: { type: "none" },
			})
		);
	});

	it("add app details: the client and its secret", async () => {
		const { screen, calls } = await shown(oauth({ connected: false }));
		await press(screen.baseElement, "Add app details");
		const id = await found(screen.baseElement, 'form input[placeholder="Client ID"]');
		type(id, "mine");
		type(screen.baseElement.querySelector('form input[type="password"]'), "hush");
		type(screen.baseElement.querySelector("form textarea"), "read");
		await press(screen.baseElement, "Save");
		expect(await sent(calls)).toEqual(
			patch({
				id: "connector:o",
				auth: { type: "oauth_client", clientId: "mine", clientSecret: "hush" },
				scopes: ["read"],
			})
		);
	});

	const ownKey = () =>
		connector({ id: "u", name: "Own", auth: "user-key", scope: "deployment", manageable: false });
	const keyUrl = { method: "PUT", url: "/api/v3/connectors/key" };

	it("save, check and remove the user's own key", async () => {
		vi.stubGlobal("confirm", () => true);
		const { screen, calls } = await shown(ownKey());
		await press(screen.baseElement, "Replace key");
		type(await found(screen.baseElement, '[data-testid="key-form"] input'), " sk ");
		await press(screen.baseElement, "Save");
		await vi.waitFor(() =>
			expect(screen.baseElement.querySelector('[data-testid="key-form"]')).toBeNull()
		);
		await press(screen.baseElement, "Check key");
		await vi.waitFor(() => expect(calls).toHaveLength(2));
		await press(screen.baseElement, "Remove key");
		await vi.waitFor(() => expect(calls).toHaveLength(3));
		expect(calls).toEqual([
			{ ...keyUrl, body: { id: "connector:u", key: "sk" } },
			{ ...keyUrl, body: { id: "connector:u" } },
			post("sign-out", { id: "connector:u" }),
		]);
	});

	it("says a name is taken only for a conflict about the name", async () => {
		const { screen } = await shown(oauth(), () =>
			Response.json({ code: "conflict", detail: "It changed meanwhile." }, { status: 409 })
		);
		await press(screen.baseElement, "Edit");
		await found(screen.baseElement, "form textarea");
		await press(screen.baseElement, "Save changes");
		await expect.element(screen.getByText("It changed meanwhile.")).toBeInTheDocument();
		expect(screen.baseElement.querySelector('[data-testid="name-error"]')).toBeNull();
	});
});

describe("ConnectorsSection: a list changed elsewhere", () => {
	beforeEach(async () => {
		// Earlier cases' mounts stay in the document otherwise.
		await unmountRendered();
		vi.unstubAllGlobals();
		connectors.set([]);
		allMcpServers.set([]);
		setPage({ url: "/chat/resources?tab=mcp" });
		resetAppResume();
	});
	afterEach(async () => {
		await unmountRendered();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const later = () => connector({ id: "later", name: "Added later" });

	it("shows it when the app comes back, without a remount", async () => {
		const list = [MINE()];
		stubApi(list);
		const screen = await mount();
		await expect.element(screen.getByText("Mine", { exact: true })).toBeInTheDocument();
		list.push(later());
		window.dispatchEvent(new Event("online"));
		await expect.element(screen.getByText("Added later")).toBeInTheDocument();
	});

	it("shows it in time while the page is in view", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const list = [MINE()];
		stubApi(list);
		const screen = await mount();
		await expect.element(screen.getByText("Mine", { exact: true })).toBeInTheDocument();
		list.push(later());
		await vi.advanceTimersByTimeAsync(8000);
		await expect.element(screen.getByText("Added later")).toBeInTheDocument();
	});

	it("shows it on Refresh", async () => {
		const list = [MINE()];
		stubApi(list);
		const screen = await renderWithApp(MCPServerManager, {} as never);
		await expect.element(screen.getByText("Mine", { exact: true })).toBeInTheDocument();
		list.push(later());
		await screen.getByRole("button", { name: "Refresh" }).click();
		await expect.element(screen.getByText("Added later")).toBeInTheDocument();
	});

	it("offers Sign in again when the page is still there after the consent screen opened", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
				(init?.method ?? "GET") === "GET"
					? connectorListing([
							connector({
								id: "o",
								name: "Oauth",
								auth: "oauth",
								connected: false,
								canAuthorize: true,
							}),
						])
					: Response.json({ authorizeUrl: "#consent" })
			)
		);
		const screen = await mount();
		await openRow("Oauth");
		const button = screen.getByRole("button", { name: "Sign in" });
		await button.click();
		await expect.element(button).toBeDisabled();
		window.dispatchEvent(new Event("online"));
		await expect.element(button).toBeEnabled();
		window.location.hash = "";
	});
});
