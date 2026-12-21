/**
 * Every request the connector OAuth flow makes goes through `ssrfSafeFetch`
 * (ADR 0163). The SDK drives the protocol now, so this is the test that fails
 * if a code path ever reaches for plain `fetch`: registration, the code
 * exchange and a refresh are each run, and the global `fetch` must stay unused.
 */
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";

const safeFetch = vi.fn();
vi.mock("#lib/server/urlSafety.ts", () => ({
	ssrfSafeFetch: (...a: unknown[]) => safeFetch(...a),
}));

beforeAll(async () => {
	await ready;
}, 30000);

function connector(over: Record<string, unknown> = {}) {
	return {
		_id: new ObjectId(),
		userId: new ObjectId(),
		scope: "user" as const,
		name: "Example",
		url: "https://mcp.example.com/mcp",
		auth: "oauth" as const,
		oauth: {
			issuer: "https://auth.example.com",
			authorizationEndpoint: "https://auth.example.com/authorize",
			tokenEndpoint: "https://auth.example.com/token",
			registrationEndpoint: "https://auth.example.com/register",
			resource: "https://mcp.example.com/mcp",
			supportsS256: true,
		},
		createdAt: new Date(),
		updatedAt: new Date(),
		...over,
	};
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the connector OAuth transport", () => {
	let globalFetch: ReturnType<typeof vi.spyOn>;

	beforeEach(async () => {
		safeFetch.mockReset();
		globalFetch = vi.spyOn(globalThis, "fetch");
		await collections.mcpConnectors.deleteMany({});
		await collections.mcpOauthPending.deleteMany({});
		await collections.mcpTokens.deleteMany({});
	}, 20000);

	afterEach(() => globalFetch.mockRestore());

	it("registers, begins, exchanges a code and refreshes, all through ssrfSafeFetch", async () => {
		const { beginAuthorization, completeAuthorization, bearerFor } = await import("./oauth");
		const { seal } = await import("./secretBox");
		const c = connector();
		await collections.mcpConnectors.insertOne(c as never);

		// 1. No registration yet, so beginning registers dynamically.
		safeFetch.mockResolvedValueOnce(
			json(
				{ client_id: "dcr-client", redirect_uris: ["https://chat.example.org/mcp/callback"] },
				201
			)
		);
		const url = new URL(
			await beginAuthorization({ connector: c as never, userId: c.userId, sessionId: "sess" })
		);
		expect(safeFetch).toHaveBeenCalledTimes(1);
		expect(String(safeFetch.mock.calls[0][0])).toBe("https://auth.example.com/register");
		expect(url.searchParams.get("client_id")).toBe("dcr-client");

		// 2. The code comes back to the same session.
		safeFetch.mockResolvedValueOnce(
			json({ access_token: "a1", refresh_token: "r1", token_type: "Bearer", expires_in: 1 })
		);
		await completeAuthorization({
			state: url.searchParams.get("state") as string,
			code: "the-code",
			sessionId: "sess",
		});
		expect(safeFetch).toHaveBeenCalledTimes(2);
		expect(String(safeFetch.mock.calls[1][0])).toBe("https://auth.example.com/token");
		const exchange = new URLSearchParams(safeFetch.mock.calls[1][1].body);
		expect(exchange.get("grant_type")).toBe("authorization_code");
		expect(exchange.get("code")).toBe("the-code");
		expect(exchange.get("client_id")).toBe("dcr-client");
		expect(exchange.get("resource")).toBe("https://mcp.example.com/mcp");

		// 3. The access token is about to expire, so a call refreshes it.
		const stored = await collections.mcpConnectors.findOne({ _id: c._id });
		await collections.mcpTokens.updateOne(
			{ connectorId: c._id },
			{ $set: { expiresAt: new Date(Date.now() - 1000), accessTokenSealed: seal("a1") } }
		);
		safeFetch.mockResolvedValueOnce(json({ access_token: "a2", token_type: "Bearer" }));
		expect(await bearerFor({ connector: stored as never, userId: c.userId })).toBe("a2");
		expect(safeFetch).toHaveBeenCalledTimes(3);
		expect(String(safeFetch.mock.calls[2][0])).toBe("https://auth.example.com/token");
		expect(new URLSearchParams(safeFetch.mock.calls[2][1].body).get("grant_type")).toBe(
			"refresh_token"
		);

		// The point of the test: nothing took another road.
		expect(globalFetch).not.toHaveBeenCalled();
		for (const call of safeFetch.mock.calls) expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
	});

	it("makes no discovery request of its own: the stored metadata is used", async () => {
		const { beginAuthorization, staticRegistration } = await import("./oauth");
		const c = connector({ registration: staticRegistration({ clientId: "pasted" }) });
		await collections.mcpConnectors.insertOne(c as never);
		await beginAuthorization({ connector: c as never, userId: c.userId, sessionId: "s" });
		expect(safeFetch).not.toHaveBeenCalled();
		expect(globalFetch).not.toHaveBeenCalled();
	});

	it("drops the token when a refresh is refused, rather than starting a sign-in", async () => {
		const { bearerFor, staticRegistration } = await import("./oauth");
		const { seal } = await import("./secretBox");
		const c = connector({ registration: staticRegistration({ clientId: "pasted" }) });
		await collections.mcpTokens.insertOne({
			_id: new ObjectId(),
			connectorId: c._id,
			userId: c.userId,
			accessTokenSealed: seal("old"),
			refreshTokenSealed: seal("dead"),
			expiresAt: new Date(Date.now() - 1000),
			createdAt: new Date(),
			updatedAt: new Date(),
		} as never);
		safeFetch.mockImplementation(() => Promise.resolve(json({ error: "invalid_grant" }, 400)));

		expect(await bearerFor({ connector: c as never, userId: c.userId })).toBeNull();
		expect(await collections.mcpTokens.findOne({ connectorId: c._id })).toBeNull();
		expect(await collections.mcpOauthPending.countDocuments({ connectorId: c._id })).toBe(0);
		expect(globalFetch).not.toHaveBeenCalled();
	});
});
