import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ values: {} as Record<string, string> }));
vi.mock("#lib/server/config.ts", () => ({
	config: new Proxy({}, { get: (_t, key: string) => env.values[key] ?? "" }),
}));

const { browserEnabled, browserSettings, fileLimitBytes } = await import("./settings");

beforeEach(() => {
	env.values = {};
});

describe("browser settings", () => {
	it("is off by default, with the default file limit and empty lists", () => {
		expect(browserEnabled()).toBe(false);
		expect(browserSettings()).toEqual({
			enabled: false,
			maxFileBytes: 100 * 1024 * 1024,
			rules: { allow: [], deny: [] },
		});
	});

	it("is on only for exactly true", () => {
		for (const value of ["TRUE", "1", "yes", "on", ""]) {
			env.values.CHAT_BROWSER_ENABLED = value;
			expect(browserEnabled()).toBe(false);
		}
		env.values.CHAT_BROWSER_ENABLED = "true";
		expect(browserEnabled()).toBe(true);
	});

	it("reads the file limit and the lists (the retired browsing agent's model and budgets are ignored)", () => {
		env.values = {
			CHAT_BROWSER_ENABLED: "true",
			CHAT_BROWSER_MODEL: " browser-model ",
			CHAT_BROWSER_MAX_STEPS: "40",
			CHAT_BROWSER_MAX_FILE_MB: "250",
			CHAT_BROWSER_SITES_ALLOW: "shop.example.com\n*.example.org",
			CHAT_BROWSER_SITES_DENY: "bank.test, https://pay.test/x",
		};
		expect(browserSettings()).toEqual({
			enabled: true,
			maxFileBytes: 250 * 1024 * 1024,
			rules: { allow: ["shop.example.com", "*.example.org"], deny: ["bank.test", "pay.test"] },
		});
	});

	it("the file limit is 100 MB by default, clamped to 1 to 1024 MB, and 100 on junk", () => {
		const MB = 1024 * 1024;
		expect(fileLimitBytes(undefined)).toBe(100 * MB);
		expect(fileLimitBytes("")).toBe(100 * MB);
		expect(fileLimitBytes("abc")).toBe(100 * MB);
		expect(fileLimitBytes("0")).toBe(1 * MB);
		expect(fileLimitBytes("-5")).toBe(1 * MB);
		expect(fileLimitBytes("50")).toBe(50 * MB);
		expect(fileLimitBytes("999999")).toBe(1024 * MB);
	});
});
