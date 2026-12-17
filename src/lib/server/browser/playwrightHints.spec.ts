import { describe, expect, it } from "vitest";
import { PLAYWRIGHT_SERVER, withPlaywrightHint } from "./playwrightHints";

describe("what the model is told about files for the managed Playwright server", () => {
	it('adds one sentence about {"$file"} to the two file tools, once', () => {
		for (const tool of ["browser_file_upload", "browser_drop"]) {
			const out = withPlaywrightHint(PLAYWRIGHT_SERVER, tool, "Upload one or multiple files");
			expect(out).toContain('{"$file": "<file name>"}');
			expect(out?.startsWith("Upload one or multiple files ")).toBe(true);
			expect(withPlaywrightHint(PLAYWRIGHT_SERVER, tool, out)).toBe(out);
		}
		expect(withPlaywrightHint(PLAYWRIGHT_SERVER, "browser_drop", undefined)).toContain("$file");
	});

	it("leaves every other tool and every other server alone", () => {
		expect(withPlaywrightHint(PLAYWRIGHT_SERVER, "browser_click", "Click")).toBe("Click");
		expect(withPlaywrightHint("other", "browser_file_upload", "Upload")).toBe("Upload");
	});
});
