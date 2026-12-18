import { describe, expect, it, vi } from "vitest";
import { mayUse, permissionHandlers, type MicAccess } from "../src/main/permissions.ts";

const origin = "https://cerea.example.org";
const idp = "https://idp.example.org";
const mic = (o: Partial<MicAccess> = {}): MicAccess => ({
	platform: "linux",
	status: () => "granted",
	ask: async () => true,
	...o,
});
const ask = (h: ReturnType<typeof permissionHandlers>, perm: string, d: object) =>
	new Promise<boolean>((r) => h.request(perm, d, r));
const audio = { requestingUrl: `${origin}/chat`, isMainFrame: true, mediaTypes: ["audio"] };

describe("microphone permission", () => {
	const h = permissionHandlers(() => origin, mic());

	it("grants audio alone to the server's main frame", async () => {
		expect(await ask(h, "media", audio)).toBe(true);
		expect(h.check("media", origin, { mediaType: "audio", isMainFrame: true })).toBe(true);
		expect(h.check("media", origin, { mediaType: "unknown", isMainFrame: true })).toBe(true);
	});

	it("refuses video, alone or with audio, and requests with no type", async () => {
		expect(await ask(h, "media", { ...audio, mediaTypes: ["video"] })).toBe(false);
		expect(await ask(h, "media", { ...audio, mediaTypes: ["audio", "video"] })).toBe(false);
		expect(await ask(h, "media", { ...audio, mediaTypes: [] })).toBe(false);
		expect(h.check("media", origin, { mediaType: "video" })).toBe(false);
	});

	it("refuses another origin, the identity provider, a sub-frame and a bad url", async () => {
		expect(await ask(h, "media", { ...audio, requestingUrl: `${idp}/login` })).toBe(false);
		expect(await ask(h, "media", { ...audio, requestingUrl: "https://evil.example/" })).toBe(false);
		expect(await ask(h, "media", { ...audio, isMainFrame: false })).toBe(false);
		expect(await ask(h, "media", { ...audio, requestingUrl: "not a url" })).toBe(false);
		expect(h.check("media", idp, { mediaType: "audio" })).toBe(false);
		expect(h.check("media", origin, { mediaType: "audio", isMainFrame: false })).toBe(false);
		expect(h.check("media", undefined, { mediaType: "audio" })).toBe(false);
	});

	it("refuses everything while no server is chosen, and other permissions", async () => {
		const none = permissionHandlers(() => "", mic());
		expect(await ask(none, "media", audio)).toBe(false);
		expect(await ask(h, "geolocation", audio)).toBe(false);
		expect(await ask(h, "clipboard-sanitized-write", audio)).toBe(true);
		expect(mayUse("camera", origin, origin)).toBe(false);
	});

	it("on macOS asks the system once when not yet granted, and denies on refusal", async () => {
		const askFn = vi.fn(async () => false);
		const mac = permissionHandlers(
			() => origin,
			mic({ platform: "darwin", status: () => "not-determined", ask: askFn })
		);
		expect(await ask(mac, "media", audio)).toBe(false);
		expect(askFn).toHaveBeenCalledTimes(1);
		const yes = permissionHandlers(
			() => origin,
			mic({ platform: "darwin", status: () => "not-determined", ask: async () => true })
		);
		expect(await ask(yes, "media", audio)).toBe(true);
		const denied = permissionHandlers(
			() => origin,
			mic({ platform: "darwin", status: () => "denied", ask: async () => false })
		);
		expect(await ask(denied, "media", audio)).toBe(false);
		// Never asked for a request the rule already refuses.
		await ask(mac, "media", { ...audio, mediaTypes: ["video"] });
		expect(askFn).toHaveBeenCalledTimes(1);
	});
});

describe("the browser panel keeps no microphone", () => {
	it("denies every permission, in the request and the check handler", async () => {
		const { readFileSync } = await import("node:fs");
		const src = readFileSync(new URL("../src/main/browserPanel.ts", import.meta.url), "utf8");
		expect(src).toContain("ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));");
		expect(src).toContain("ses.setPermissionCheckHandler(() => false);");
		expect(src).not.toContain("permissionHandlers");
	});

	it("is on its own partition, apart from the Cerea view's", async () => {
		const { ceraePartition, panelPartition } = await import("../src/main/profiles.ts");
		expect(panelPartition("0123456789ab")).not.toBe(ceraePartition("0123456789ab"));
	});
});
