import { describe, it, expect } from "vitest";
import { isReadOnlyTool, runsWithoutAsking } from "./readOnlyTool";
import type { McpToolMapping } from "./tools";

const entry = (annotations?: unknown): McpToolMapping => ({
	fnName: "srv_t",
	server: "srv",
	tool: "t",
	...(annotations === undefined
		? {}
		: { annotations: annotations as McpToolMapping["annotations"] }),
});

describe("isReadOnlyTool", () => {
	it("is true for readOnlyHint true alone, or with destructiveHint false", () => {
		expect(isReadOnlyTool(entry({ readOnlyHint: true }))).toBe(true);
		expect(isReadOnlyTool(entry({ readOnlyHint: true, destructiveHint: false }))).toBe(true);
	});

	it("is false when the hint is false, missing or the entry declares nothing", () => {
		expect(isReadOnlyTool(entry({ readOnlyHint: false }))).toBe(false);
		expect(isReadOnlyTool(entry({ idempotentHint: true }))).toBe(false);
		expect(isReadOnlyTool(entry())).toBe(false);
		expect(isReadOnlyTool(undefined)).toBe(false);
	});

	it("is false when destructiveHint is also true", () => {
		expect(isReadOnlyTool(entry({ readOnlyHint: true, destructiveHint: true }))).toBe(false);
	});

	it("is false for a non-boolean readOnlyHint", () => {
		expect(isReadOnlyTool(entry({ readOnlyHint: "true" }))).toBe(false);
		expect(isReadOnlyTool(entry({ readOnlyHint: 1 }))).toBe(false);
	});
});

describe("runsWithoutAsking", () => {
	const server = { name: "gitlab", url: "https://gitlab.test/mcp" };

	it("covers a read-only tool of an ordinary connector", () => {
		expect(runsWithoutAsking(entry({ readOnlyHint: true }), server)).toBe(true);
	});

	it("never covers the managed Playwright server, by name or by machine address", () => {
		expect(
			runsWithoutAsking(entry({ readOnlyHint: true }), {
				name: "Browser · on box",
				url: "machine://dev1/cerea-playwright?user=u",
			})
		).toBe(false);
		expect(
			runsWithoutAsking(entry({ readOnlyHint: true }), { name: "cerea-playwright", url: "x" })
		).toBe(false);
	});

	it("does not cover a call whose server is unknown", () => {
		expect(runsWithoutAsking(entry({ readOnlyHint: true }), undefined)).toBe(false);
	});
});
