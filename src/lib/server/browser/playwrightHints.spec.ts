import { describe, expect, it } from "vitest";
import { isPlaywrightConfig, withPlaywrightHint } from "./playwrightHints";

// A local connector goes by its display name; only its machine:// address says it is the managed server.
const PW = {
	name: "Browser · on e2e-box",
	url: "machine://0123456789abcdef01234567/cerea-playwright?user=76543210fedcba9876543210",
};

describe("what the model is told about files for the managed Playwright server", () => {
	it('adds one sentence about {"$file"} to the two file tools, once', () => {
		for (const tool of ["browser_file_upload", "browser_drop"]) {
			const out = withPlaywrightHint(PW, tool, "Upload one or multiple files");
			expect(out).toContain('{"$file": "<file name>"}');
			expect(out?.startsWith("Upload one or multiple files ")).toBe(true);
			expect(withPlaywrightHint(PW, tool, out)).toBe(out);
		}
		expect(withPlaywrightHint(PW, "browser_drop", undefined)).toContain("$file");
	});

	it("tells the model that browser_evaluate is for reading, once, on the managed server only", () => {
		const out = withPlaywrightHint(PW, "browser_evaluate", "Evaluate JavaScript on page");
		expect(out).toContain("only to read or compute from the page");
		expect(out).toContain("never through a script");
		expect(withPlaywrightHint(PW, "browser_evaluate", out)).toBe(out);
		expect(
			withPlaywrightHint({ name: "other", url: "https://x.example/mcp" }, "browser_evaluate", "E")
		).toBe("E");
	});

	it("leaves every other tool and every other server alone", () => {
		expect(withPlaywrightHint(PW, "browser_click", "Click")).toBe("Click");
		const other = {
			name: "Browser · on e2e-box",
			url: "machine://0123456789abcdef01234567/cerea-files?user=u",
		};
		expect(withPlaywrightHint(other, "browser_file_upload", "Upload")).toBe("Upload");
		expect(
			withPlaywrightHint(
				{ name: "other", url: "https://x.example/mcp" },
				"browser_file_upload",
				"Upload"
			)
		).toBe("Upload");
	});

	it("finds the managed server by its machine address, not its display name", () => {
		expect(isPlaywrightConfig(PW)).toBe(true);
		expect(isPlaywrightConfig({ name: "cerea-playwright", url: "https://x.example/mcp" })).toBe(
			true
		);
		expect(
			isPlaywrightConfig({ name: "Browser · on box", url: "machine://d/cerea-browser?user=u" })
		).toBe(false);
	});
});
