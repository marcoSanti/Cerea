/**
 * The gateway's `sessions_valid_after` at sign-in: the identity provider's own session may answer
 * without asking for a password, and that sign-in must not open a chat session. The real routes
 * behind the real hook, a mock provider that keeps a session, and the gateway's identity endpoints.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestHandler } from "@sveltejs/kit";
import { startMockOidc, type BrowserUser } from "../../../../tests/mock-oidc.ts";
import { mockGateway, type MockPerson } from "#lib/server/identity/mockGateway.ts";

const cfg = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock("#lib/server/appConfig.ts", async (original) => {
	const real = await original<typeof import("#lib/server/appConfig.ts")>();
	return {
		...real,
		appConfig: new Proxy(real.appConfig, {
			get: (target, key) =>
				typeof key === "string" && key in cfg.values ? cfg.values[key] : Reflect.get(target, key),
		}),
	};
});

const ADA: BrowserUser = { sub: "ada", name: "Ada", email: "ada@example.org", authAgeS: 3600 };
const GATEWAY = "http://gateway.invalid/v1";

const oidc = await startMockOidc(0, { browser: { ...ADA } });
cfg.values = {
	OPENID_PROVIDER_URL: oidc.issuer,
	OPENID_CLIENT_ID: "cerea",
	OPENID_CLIENT_SECRET: "secret",
	OPENID_INTERNAL_URL: "",
	OPENID_NAME_CLAIM: "name",
	COOKIE_NAME: "session",
	OPENAI_BASE_URL: GATEWAY,
	USE_USER_TOKEN: true,
};

/** The gateway knows one person, whatever access token the provider minted for this sign-in. */
const gateway = mockGateway();
const person: MockPerson = { id: "gw-ada", identities: [] };
const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
	const url = input instanceof Request ? input.url : String(input);
	if (!url.startsWith(GATEWAY)) return realFetch(input, init);
	// The model list is read when the server loads.
	if (url.endsWith("/models")) return Promise.resolve(Response.json({ data: [{ id: "m" }] }));
	const token = (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer /, "");
	gateway.tokens.set(token, person);
	return gateway.fetch(input, init);
});

const { testRequest, TEST_ORIGIN } = await import("#lib/server/__tests__/testRequest.ts");
const database = await import("#lib/server/database.ts");
await database.ready;
const { collections } = database;
const login = (await import("../+server")).GET as RequestHandler;
const callback = (await import("./+server")).GET as RequestHandler;

class Browser {
	jar = new Map<string, string>();
	/** The provider's own session cookie. */
	sso = "";
	/** How often the provider asked for the password. */
	prompts = 0;

	get cookie() {
		return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
	}

	async send(path: string) {
		const res = await testRequest(path.startsWith("/login/callback") ? callback : login, {
			path,
			headers: { cookie: this.cookie },
		});
		for (const line of res.headers.getSetCookie()) {
			const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
			if (/Max-Age=0/.test(line)) this.jar.delete(name);
			else this.jar.set(name, value);
		}
		return res;
	}

	async go(path: string) {
		return (await this.send(path)).headers.get("location") ?? "";
	}

	/** The provider: answers at once from its session, else asks for the password. */
	async atProvider(address: string) {
		expect(address.startsWith(`${oidc.issuer}/authorize`)).toBe(true);
		let res = await realFetch(address, { headers: { cookie: this.sso }, redirect: "manual" });
		if (res.status === 200) {
			this.prompts += 1;
			res = await realFetch(address, { method: "POST", redirect: "manual" });
			this.sso = res.headers.getSetCookie()[0].split(";")[0];
		}
		const back = new URL(res.headers.get("location") ?? "");
		return `${back.pathname}${back.search}`;
	}

	/** `/login` to the provider and back: the callback's answer. */
	async signIn(path: string) {
		return this.send(await this.atProvider(await this.go(path)));
	}
}

const location = (res: Response) => res.headers.get("location") ?? "";
const sessions = () => collections.sessions.find({}).toArray();
const cutOff = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();

async function clear() {
	await collections.users.deleteMany({});
	await collections.sessions.deleteMany({});
	await collections.conversations.deleteMany({});
}

beforeEach(async () => {
	await clear();
	oidc.browser = { ...ADA };
	person.sessionsValidAfter = null;
	cfg.values.USE_USER_TOKEN = true;
	cfg.values.ALTERNATIVE_REDIRECT_URLS = "";
});

afterAll(async () => {
	await clear();
	await oidc.close();
	vi.unstubAllGlobals();
});

/** A browser whose provider session is an hour old, with the chat session already ended. */
async function signedOutElsewhere() {
	const browser = new Browser();
	await browser.signIn("/login?offline=1");
	await collections.sessions.deleteMany({});
	person.sessionsValidAfter = cutOff(600);
	return browser;
}

describe("a sign-in the provider answers from before the cut-off", () => {
	it("makes no session and asks for the password, then signs in and returns", async () => {
		const browser = await signedOutElsewhere();
		const users = await collections.users.find({}).toArray();

		const refused = await browser.signIn("/login?offline=1&next=/chats");
		const again = new URL(location(refused), TEST_ORIGIN);
		expect(again.pathname).toBe("/login");
		expect(Object.fromEntries(again.searchParams)).toEqual({
			reauth: "1",
			offline: "1",
			next: "/chats",
		});
		expect(await sessions()).toHaveLength(0);
		expect(await collections.users.find({}).toArray()).toEqual(users);
		expect(browser.prompts).toBe(1);

		const done = await browser.signIn(location(refused));
		expect(oidc.authorizations.at(-1)?.get("prompt")).toBe("login");
		expect(browser.prompts).toBe(2);
		expect(location(done)).toBe("/chats");
		expect(await sessions()).toHaveLength(1);
	});

	it("keeps an alternative redirect URL for the forced sign-in", async () => {
		const alternative = "http://127.0.0.1:5173/login/callback";
		cfg.values.ALTERNATIVE_REDIRECT_URLS = JSON.stringify([alternative]);
		const browser = await signedOutElsewhere();

		const refused = await browser.signIn(
			`/login?offline=1&callback=${encodeURIComponent(alternative)}`
		);

		const again = new URL(location(refused), TEST_ORIGIN);
		expect(again.searchParams.get("callback")).toBe(alternative);
		await browser.signIn(location(refused));
		expect(oidc.authorizations.at(-1)?.get("redirect_uri")).toBe(alternative);
	});

	it("leaves the browser's previous session as it was", async () => {
		const browser = new Browser();
		await browser.signIn("/login?offline=1");
		const kept = async () =>
			(await sessions()).map(({ sessionId, userId, createdAt, oauth }) => ({
				sessionId,
				userId,
				createdAt,
				oauth,
			}));
		const before = await kept();
		const cookie = browser.jar.get("session");
		person.sessionsValidAfter = cutOff(600);

		await browser.signIn("/login?offline=1");

		expect(browser.jar.get("session")).toBe(cookie);
		expect(await kept()).toEqual(before);
	});

	it("is refused when the forced sign-in is still too old", async () => {
		const browser = await signedOutElsewhere();
		oidc.browser = { ...ADA, ignoresPromptLogin: true };

		const forced = location(await browser.signIn("/login?offline=1&next=/chats"));
		const res = await browser.signIn(forced);

		expect(res.status).toBe(403);
		expect((await res.json()).message).toContain("sign out of your sign-in provider");
		expect(await sessions()).toHaveLength(0);
	});
});

describe("a sign-in that goes through", () => {
	it("is one made after the cut-off", async () => {
		const browser = await signedOutElsewhere();
		person.sessionsValidAfter = cutOff(7200);
		expect(location(await browser.signIn("/login?offline=1&next=/chats"))).toBe("/chats");
		expect(await sessions()).toHaveLength(1);
	});

	it("is one whose ID token does not say when the password was typed", async () => {
		const browser = await signedOutElsewhere();
		oidc.browser = { ...ADA, noAuthTime: true };
		browser.sso = "";
		expect(location(await browser.signIn("/login?offline=1&next=/chats"))).toBe("/chats");
		expect(await sessions()).toHaveLength(1);
	});

	it("is any of them without a gateway preset", async () => {
		const browser = await signedOutElsewhere();
		cfg.values.USE_USER_TOKEN = false;
		expect(location(await browser.signIn("/login?offline=1&next=/chats"))).toBe("/chats");
		expect(await sessions()).toHaveLength(1);
	});
});
