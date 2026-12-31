import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

const gatewayPostMock: ReturnType<typeof vi.fn> = vi.fn();

vi.mock("#lib/server/gatewayServer.ts", () => {
	class GatewayCallFailed extends Error {
		constructor(
			readonly status: number,
			message: string,
			readonly code?: string
		) {
			super(message);
			this.name = "GatewayCallFailed";
		}
	}
	return {
		GatewayCallFailed,
		gateway: { get: vi.fn(), post: gatewayPostMock, del: vi.fn() },
	};
});

vi.mock("#lib/server/config.ts", () => ({
	config: { OPENAI_BASE_URL: "https://gateway.example/v1" },
}));

const { createGatewaySearchBuiltins, findSearchBackends, WEB_SEARCH_TOOL_NAME } =
	await import("./gatewaySearchTool");
type BuiltinTool = import("./types").BuiltinTool;

const CTX = { uuid: "call-1" } as Parameters<BuiltinTool["execute"]>[1];

const searchAnswer = {
	results: [
		{ title: "First", url: "https://example.org/1", snippet: "One." },
		{ title: "Second", url: "https://example.org/2", snippet: "Two." },
	],
	backend: "exa",
};

const builtins = () =>
	createGatewaySearchBuiltins({
		token: "bearer-token",
		searchModelIds: ["exa"],
		allowedFetchUrls: new Set<string>(),
	});

beforeEach(() => {
	gatewayPostMock.mockReset();
	gatewayPostMock.mockResolvedValue(searchAnswer);
});

describe("createGatewaySearchBuiltins", () => {
	it("withholds the tool when no search backend is granted", () => {
		expect(createGatewaySearchBuiltins({ token: "bearer-token", searchModelIds: [] })).toEqual([]);
	});

	it("sends one unified shape to the unified route, never a vendor dialect", async () => {
		const [tool] = builtins() as BuiltinTool[];
		expect(tool.name).toBe(WEB_SEARCH_TOOL_NAME);

		const parameters = tool.definition.function.parameters as {
			properties: Record<string, unknown>;
		};
		// No backend enum, no depth: the group policy picks the backend and
		// the vendor always runs its default depth.
		expect(Object.keys(parameters.properties).sort()).toEqual(["max_results", "query"]);

		const outcome = await tool.execute({ query: "european cloud providers", max_results: 7 }, CTX);
		expect(gatewayPostMock).toHaveBeenCalledWith("bearer-token", "search", {
			query: "european cloud providers",
			max_results: 7,
		});
		expect(outcome).toEqual({
			resultText:
				"1. First\nhttps://example.org/1\nOne.\n\n" +
				"2. Second\nhttps://example.org/2\nTwo.\n\n" +
				"(2 results via exa)",
		});
	});

	it("searches with the current token in a long run", async () => {
		const [tool] = builtins() as BuiltinTool[];
		await tool.execute({ query: "x" }, { ...CTX, freshToken: async () => "fresh-token" });
		expect(gatewayPostMock).toHaveBeenCalledWith("fresh-token", "search", expect.anything());
	});

	it("drops results without a usable URL and names untitled ones", async () => {
		gatewayPostMock.mockResolvedValue({
			results: [
				{ title: "Kept", url: "https://example.org/kept", snippet: "Yes." },
				{ title: "Nowhere", snippet: "No URL." },
				{ url: "https://example.org/untitled" },
			],
			backend: "linkup",
		});
		const [tool] = builtins() as BuiltinTool[];

		const outcome = await tool.execute({ query: "anything" }, CTX);
		expect(outcome).toEqual({
			resultText:
				"1. Kept\nhttps://example.org/kept\nYes.\n\n" +
				"2. untitled\nhttps://example.org/untitled\n\n" +
				"(2 results via linkup)",
		});
	});

	it("refuses an empty query and a missing credential without calling", async () => {
		const [tool] = builtins() as BuiltinTool[];
		expect(await tool.execute({ query: "   " }, CTX)).toEqual({
			error: "The search needs a query.",
		});
		expect(gatewayPostMock).not.toHaveBeenCalled();

		const [noToken] = createGatewaySearchBuiltins({
			searchModelIds: ["exa"],
		}) as BuiltinTool[];
		expect(await noToken.execute({ query: "anything" }, CTX)).toEqual({
			error: "No search credential for this session.",
		});
	});

	it("turns a gateway failure into a model-readable error", async () => {
		const { GatewayCallFailed } = await import("#lib/server/gatewayServer.ts");
		gatewayPostMock.mockRejectedValue(
			new GatewayCallFailed(404, "No search provider is configured.")
		);
		const [tool] = builtins() as BuiltinTool[];

		expect(await tool.execute({ query: "anything" }, CTX)).toEqual({
			error: "Search failed: No search provider is configured.",
		});
	});

	it("registers result URLs as later fetch targets", async () => {
		const allowedFetchUrls = new Set<string>();
		const rememberAddresses = vi.fn(async () => {});
		const [tool] = createGatewaySearchBuiltins({
			token: "bearer-token",
			searchModelIds: ["exa"],
			allowedFetchUrls,
			rememberAddresses,
		}) as BuiltinTool[];

		await tool.execute({ query: "anything" }, CTX);
		expect(allowedFetchUrls).toEqual(new Set(["https://example.org/1", "https://example.org/2"]));
		// Also for the conversation's later messages.
		expect(rememberAddresses).toHaveBeenCalledWith([
			"https://example.org/1",
			"https://example.org/2",
		]);
	});
});

describe("unified search options", () => {
	const asked = {
		query: "x",
		include_text: true,
		freshness: "week",
		language: "fr",
		include_domains: ["europa.eu", " "],
		exclude_domains: ["spam.example"],
	};
	type Card = { id: string; options: string[] | null; isDefault?: boolean };
	const withCards = (backends: Card[]) =>
		createGatewaySearchBuiltins({
			token: "bearer-token",
			searchModelIds: backends.map((b) => b.id),
			searchBackends: backends.map((b) => ({ ...b, isDefault: b.isDefault ?? null })) as never,
		})[0] as BuiltinTool;
	const props = (tool: BuiltinTool) =>
		Object.keys(
			(tool.definition.function.parameters as { properties: Record<string, unknown> }).properties
		).sort();

	it("offers and sends the options of the default backend's card, naming no backend", async () => {
		const tool = withCards([
			{
				id: "exa",
				options: ["include_text", "freshness", "include_domains", "exclude_domains"],
				isDefault: true,
			},
			{ id: "linkup", options: [], isDefault: false },
		]);
		expect(props(tool)).toEqual([
			"exclude_domains",
			"freshness",
			"include_domains",
			"include_text",
			"max_results",
			"query",
		]);
		const out = (await tool.execute(asked, CTX)) as { resultText: string };
		expect(gatewayPostMock).toHaveBeenLastCalledWith("bearer-token", "search", {
			query: "x",
			max_results: 5,
			include_text: true,
			freshness: "week",
			include_domains: ["europa.eu"],
			exclude_domains: ["spam.example"],
		});
		// language was asked for but this backend does not act on it.
		expect(out.resultText).toContain("does not support language; not applied");
	});

	it("a default card with empty options offers none and sends the basic request", async () => {
		const tool = withCards([
			{ id: "exa", options: ["freshness"], isDefault: false },
			{ id: "jina", options: [], isDefault: true },
		]);
		expect(props(tool)).toEqual(["max_results", "query"]);
		await tool.execute(asked, CTX);
		expect(gatewayPostMock).toHaveBeenLastCalledWith("bearer-token", "search", {
			query: "x",
			max_results: 5,
		});
	});

	it("an absent or null card (older gateway) sends the basic request only", async () => {
		const tool = withCards([{ id: "exa", options: null }]);
		expect(props(tool)).toEqual(["max_results", "query"]);
		await tool.execute(asked, CTX);
		expect(gatewayPostMock).toHaveBeenLastCalledWith("bearer-token", "search", {
			query: "x",
			max_results: 5,
		});
	});

	it("on an older gateway, offers only what every granted backend supports", async () => {
		const both = withCards([
			{ id: "exa", options: ["freshness", "include_text"] },
			{ id: "linkup", options: ["freshness"] },
		]);
		expect(props(both)).toEqual(["freshness", "max_results", "query"]);
		const mixed = withCards([
			{ id: "exa", options: ["freshness"] },
			{ id: "old", options: null },
		]);
		expect(props(mixed)).toEqual(["max_results", "query"]);
	});

	it("drops invalid values of an offered option", async () => {
		const tool = withCards([{ id: "exa", options: ["freshness", "include_domains"] }]);
		await tool.execute({ query: "x", freshness: "decade", include_domains: [] }, CTX);
		expect(gatewayPostMock).toHaveBeenLastCalledWith("bearer-token", "search", {
			query: "x",
			max_results: 5,
		});
	});

	it("never retries a 400, whatever its text: it is an error message", async () => {
		const { GatewayCallFailed } = await import("#lib/server/gatewayServer.ts");
		gatewayPostMock.mockRejectedValue(
			new GatewayCallFailed(400, "freshness: Extra inputs are not permitted", "invalid_request")
		);
		const tool = withCards([{ id: "exa", options: ["freshness"] }]);
		expect(await tool.execute(asked, CTX)).toEqual({
			error: "Search failed: freshness: Extra inputs are not permitted",
		});
		expect(gatewayPostMock).toHaveBeenCalledTimes(1);
	});

	it("shows published date and page text, tolerates nulls, and surfaces warnings", async () => {
		gatewayPostMock.mockResolvedValue({
			results: [
				{
					title: "Dated",
					url: "https://example.org/d",
					snippet: null,
					text: "Full page.",
					published_at: "2026-11-02T00:00:00.000Z",
					score: null,
				},
				{ title: null, url: "https://example.org/n", snippet: "S", text: null, published_at: null },
			],
			model: null,
			backend: "exa",
			usage: { requests: 1, text_results: null },
			warnings: ["language is not supported by exa; ignored", null, 3],
			vendor: null,
		});
		const tool = withCards([
			{
				id: "exa",
				options: ["include_text", "freshness", "language", "include_domains", "exclude_domains"],
			},
		]);
		const out = (await tool.execute(asked, CTX)) as { resultText: string };
		expect(out.resultText).toBe(
			"1. Dated\nhttps://example.org/d\nPublished: 2026-11-02\nPage text:\nFull page.\n\n" +
				"2. untitled\nhttps://example.org/n\nS\n\n(2 results via exa)\n\n" +
				"Notes: language is not supported by exa; ignored"
		);
	});

	it("maps each backend error code to a clear, non-leaking result", async () => {
		const { GatewayCallFailed: Failed } = await import("#lib/server/gatewayServer.ts");
		const cases: [number, string, RegExp][] = [
			[402, "payment_required", /account needs funding.*administrator/],
			[429, "backend_rate_limited", /rate limiting.*later/],
			[502, "backend_credentials_rejected", /rejected.*administrator/],
			[502, "backend_error", /returned an error/],
			[400, "search_request_rejected", /invalid \(bad freshness for this backend\)/],
		];
		const [tool] = builtins() as BuiltinTool[];
		for (const [status, code, expected] of cases) {
			gatewayPostMock.mockReset();
			gatewayPostMock.mockRejectedValue(
				new Failed(
					status,
					code === "search_request_rejected"
						? "bad freshness for this backend"
						: "x402 challenge acct_SECRET pay 0xabc",
					code
				)
			);
			const out = (await tool.execute({ query: "x" }, CTX)) as { error: string };
			expect(out.error, code).toMatch(expected);
			expect(out.error, code).not.toMatch(/SECRET|x402|0xabc/);
			expect(gatewayPostMock, code).toHaveBeenCalledTimes(1);
		}
	});
});

describe("findSearchBackends cards", () => {
	it("reads search cards nullish-tolerantly: absent or null is an older gateway", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({
					data: [
						{
							id: "exa",
							kind: "search",
							search: { unified: true, options: ["freshness", "bogus"], default: true },
						},
						{ id: "old", kind: "search" },
						{ id: "nul", kind: "search", search: null },
						{
							id: "bare",
							kind: "search",
							search: { unified: true, options: null, default: false },
						},
						{ id: "gpt", kind: "chat", search: null },
					],
				}),
			}))
		);
		expect(await findSearchBackends("bearer-token")).toEqual([
			{ id: "exa", options: ["freshness"], isDefault: true },
			{ id: "old", options: null, isDefault: null },
			{ id: "nul", options: null, isDefault: null },
			{ id: "bare", options: [], isDefault: false },
		]);
		vi.unstubAllGlobals();
	});
});

describe("findSearchBackends listing", () => {
	afterEach(() => vi.unstubAllGlobals());

	const answer = (response: () => Response) =>
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => response())
		);

	it("keeps only kind search backends", async () => {
		answer(() =>
			Response.json({
				data: [
					{ id: "exa", kind: "search" },
					{ id: "gpt-x", kind: "chat" },
					{ id: 42, kind: "search" },
				],
			})
		);
		expect((await findSearchBackends("bearer-token"))?.map((b) => b.id)).toEqual(["exa"]);
	});

	it("is empty for a listing with no search backend", async () => {
		answer(() => Response.json({ data: [] }));
		expect(await findSearchBackends("bearer-token")).toEqual([]);
	});

	it("is null when the list cannot be read", async () => {
		answer(() => new Response("", { status: 502 }));
		expect(await findSearchBackends("bearer-token")).toBeNull();
		answer(() => Response.json({}));
		expect(await findSearchBackends("bearer-token")).toBeNull();
		answer(() => {
			throw new Error("down");
		});
		expect(await findSearchBackends("bearer-token")).toBeNull();
	});
});
