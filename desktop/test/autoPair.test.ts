import { describe, expect, it, vi } from "vitest";
import { autoPair, signInAddress, type AutoPairDeps } from "../src/main/autoPair.ts";

const IDP = "https://idp.example.org";
const redirect = "http://127.0.0.1:41234/callback";
const authorize = (over: { idp?: string; redirect?: string } = {}) =>
	`${over.idp ?? IDP}/authorize?client_id=c&redirect_uri=${encodeURIComponent(over.redirect ?? redirect)}&state=s`;
const line = (u: string) => `connecting\nauthorize-url: ${u}\n`;

describe("signInAddress", () => {
	it("takes the address galopin printed when it is on the provider and returns to this computer", () => {
		expect(signInAddress(line(authorize()), IDP)).toBe(authorize());
	});
	it("ignores output that carries no address", () => {
		expect(signInAddress("opening your browser at:\n  https://x\n", IDP)).toBeUndefined();
	});
	it("refuses another provider, a return to another host, or to https", () => {
		expect(signInAddress(line(authorize({ idp: "https://evil.example" })), IDP)).toBeUndefined();
		expect(
			signInAddress(line(authorize({ redirect: "http://evil.example/callback" })), IDP)
		).toBeUndefined();
		expect(
			signInAddress(line(authorize({ redirect: "https://127.0.0.1:1/callback" })), IDP)
		).toBeUndefined();
		expect(signInAddress("authorize-url: not a url\n", IDP)).toBeUndefined();
	});
});

function deps(over: Partial<AutoPairDeps> & { code?: number | null; text?: string } = {}) {
	const calls = {
		args: [] as string[][],
		env: undefined as NodeJS.ProcessEnv | undefined,
		opened: [] as string[],
		closed: 0,
		asked: [] as string[],
	};
	let userClose: () => void = () => {};
	const d: AutoPairDeps = {
		address: "https://cerea.example.org/chat",
		idp: IDP,
		exec: async (args, o) => {
			calls.args.push(args);
			calls.env = o.env;
			o.onText(over.text ?? line(authorize()));
			return { code: over.code === undefined ? 0 : over.code, output: "" };
		},
		openSignIn: (url) => {
			calls.opened.push(url);
			const closed = new Promise<void>((r) => (userClose = r));
			return { closed, close: () => void calls.closed++ };
		},
		machineId: () => "m-1234567890",
		ask: async (id) => (calls.asked.push(id), { status: 200 }),
		...over,
	};
	return { d, calls, userClose: () => userClose() };
}

describe("autoPair", () => {
	it("enrols connectors-only over the loopback sign-in, opens it in the app, and asks for its own machine", async () => {
		const { d, calls } = deps();
		expect(await autoPair(d)).toEqual({ ok: true });
		expect(calls.args[0]).toEqual([
			"enroll",
			"--cerea",
			"https://cerea.example.org/chat",
			"--connectors-only",
			"--loopback",
		]);
		expect(calls.args[0]).not.toContain("--yes");
		expect(calls.env).toEqual({ GALOPIN_NO_BROWSER: "1" });
		expect(calls.opened).toEqual([authorize()]);
		expect(calls.closed).toBe(1);
		expect(calls.asked).toEqual(["m-1234567890"]);
	});

	it("opens nothing and stops galopin when the address is not on the provider", async () => {
		let aborted = false;
		const { d, calls } = deps({
			exec: async (_a, o) => {
				o.onText(line(authorize({ idp: "https://evil.example" })));
				aborted = o.signal.aborted;
				return { code: null, output: "" };
			},
		});
		const r = await autoPair(d);
		expect(calls.opened).toEqual([]);
		expect(aborted).toBe(true);
		expect(r.ok).toBe(false);
		expect(calls.asked).toEqual([]);
	});

	it("asks nothing when the sign-in did not finish", async () => {
		const { d, calls } = deps({ code: 1 });
		const r = await autoPair(d);
		expect(r).toMatchObject({ ok: false, why: "signin" });
		expect(calls.asked).toEqual([]);
	});

	it("stops galopin and says cancelled when the user closes the sign-in window", async () => {
		const { d, calls } = deps({
			exec: async (_a, o) => {
				o.onText(line(authorize()));
				await new Promise<void>((res) => o.signal.addEventListener("abort", () => res()));
				return { code: null, output: "" };
			},
		});
		d.openSignIn = () => ({ closed: Promise.resolve(), close: () => {} });
		const r = await autoPair(d);
		expect(r).toMatchObject({ ok: false, message: "Pairing this computer was cancelled." });
		expect(calls.asked).toEqual([]);
	});

	it.each([
		[404, "refused", /does not let computers connect/],
		[403, "refused", /does not let computers connect/],
		[401, "reauth", /sign-in on this server is too old/],
		[500, "failed", /could not be paired/],
	])("answers %i plainly", async (status, why, message) => {
		const { d } = deps({ ask: async () => ({ status }) });
		const r = await autoPair(d);
		expect(r).toMatchObject({ ok: false, why });
		expect((r as { message: string }).message).toMatch(message);
	});

	it("says so when the server cannot be reached to finish", async () => {
		const { d } = deps({
			ask: async () => {
				throw new Error("offline");
			},
		});
		expect(await autoPair(d)).toMatchObject({ ok: false, why: "failed" });
	});

	it("does not ask when galopin wrote no machine id", async () => {
		const { d, calls } = deps({ machineId: () => undefined });
		expect(await autoPair(d)).toMatchObject({ ok: false, why: "failed" });
		expect(calls.asked).toEqual([]);
	});
});
