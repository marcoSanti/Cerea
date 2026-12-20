/**
 * The diagram renderer in a real Chromium: a flowchart and a sequence diagram come back as PNGs of a real
 * size, a diagram that does not parse comes back as an error and spoils nothing else, and the page reaches
 * nothing. Needs a Chromium Playwright can launch; without one the file is skipped (CI's e2e covers the app).
 */
import { describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("#lib/server/config.ts", () => ({ config: {} }));

const { renderDiagramPictures } = await import("./mermaidRender");

const hasChromium = (() => {
	try {
		return existsSync(chromium.executablePath());
	} catch {
		return false;
	}
})();

const flow =
	"graph TD\n  A[Start] --> B{Ready?}\n  B -- yes --> C[Ship it]\n  B -- no --> D[Fix it]";
const sequence = "sequenceDiagram\n  participant U as User\n  U->>S: Export\n  S-->>U: A file";

function size(png: Buffer): { w: number; h: number } {
	expect(png.subarray(1, 4).toString()).toBe("PNG");
	return { w: png.readUInt32BE(16), h: png.readUInt32BE(20) };
}

describe.skipIf(!hasChromium)("renderDiagramPictures in a real browser", () => {
	const connectBrowser = () => chromium.launch();

	it("draws a flowchart and a sequence diagram as PNGs, and one that does not parse as an error", async () => {
		const out = await renderDiagramPictures([flow, "graph TD\n  A -->> ((", sequence], {
			connectBrowser,
		});
		expect(out).toHaveLength(3);
		for (const i of [0, 2]) {
			const picture = out[i];
			expect(picture.ok).toBe(true);
			if (picture.ok) {
				const { w, h } = size(picture.png);
				expect(w).toBeGreaterThan(200);
				expect(h).toBeGreaterThan(100);
				// twice the CSS size: a sharp picture in a page or a document
				expect(w).toBeGreaterThanOrEqual(picture.width * 2 - 2);
			}
		}
		expect(out[1].ok).toBe(false);
		if (!out[1].ok) {
			expect(out[1].error.length).toBeGreaterThan(0);
			expect(out[1].error).not.toMatch(/[:\s]$/);
		}
	}, 90_000);

	it("draws text, never an HTML label, runs nothing the source carries and reaches nothing", async () => {
		const dialogs: string[] = [];
		const requested: string[] = [];
		const watched = async () => {
			const browser = await chromium.launch();
			const open = browser.newContext.bind(browser);
			browser.newContext = (async (...args: Parameters<typeof open>) => {
				const context = await open(...args);
				context.on("request", (r) => requested.push(r.url()));
				context.on("page", (page) => page.on("dialog", (d) => dialogs.push(d.message())));
				return context;
			}) as typeof browser.newContext;
			return browser;
		};
		const out = await renderDiagramPictures(
			[
				'graph TD\n  A["<img src=x onerror=alert(1)>"] --> B\n  click A call alert(1)',
				'graph TD\n  A["<script>alert(2)</script>"] --> B\n  click A href "https://evil.example/x"',
			],
			{ connectBrowser: watched }
		);
		expect(out).toHaveLength(2);
		expect(dialogs).toEqual([]);
		expect(requested.length).toBeGreaterThan(0);
		expect(requested.every((url) => url.startsWith("https://diagram.invalid/"))).toBe(true);
	}, 60_000);

	it("gives up on a diagram that is too long without asking the browser to parse it", async () => {
		const out = await renderDiagramPictures([`graph TD\n${"A-->B\n".repeat(5000)}`], {
			connectBrowser,
		});
		expect(out[0]).toEqual({ ok: false, error: "The diagram is too long." });
	}, 60_000);

	it("is unavailable, not a crash, when there is nothing to connect to", async () => {
		await expect(
			renderDiagramPictures([flow], {
				connectBrowser: async () => {
					throw new Error("down");
				},
			})
		).rejects.toThrow(/page renderer failed/);
	});
});
