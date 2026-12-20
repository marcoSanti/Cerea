/**
 * The exports of a native document against the real converters: Gotenberg's Chromium for the PDF and the
 * document service for Word (and for the PDF without Gotenberg). Runs only when throwaway services are named:
 *
 *   docker run -d --name nexp-gotenberg -p 127.0.0.1:35871:3000 gotenberg/gotenberg:8.38.1 gotenberg \
 *     --chromium-disable-javascript --chromium-deny-private-ips --chromium-deny-public-ips
 *   (cd documents && CEREA_DOCUMENTS_SECRET=s CEREA_DOCUMENTS_HOST=127.0.0.1 CEREA_DOCUMENTS_PORT=35872 \
 *      uv run python -m cerea_documents)
 *   TEST_GOTENBERG_URL=http://127.0.0.1:35871 TEST_DOCUMENTS_URL=http://127.0.0.1:35872 \
 *   TEST_DOCUMENTS_SECRET=s [NATIVE_EXPORT_OUT=/some/dir] \
 *     npx vitest run --project=server src/lib/server/documents/nativeExport.integration.spec.ts
 *
 * `NATIVE_EXPORT_OUT` keeps the files made, to look at them. The diagrams of the fixture are drawn by a
 * Chromium this file starts itself (the stack's boxed browser stands in); without one they stay source.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const gotenberg = process.env.TEST_GOTENBERG_URL;
const documents = process.env.TEST_DOCUMENTS_URL;
const out = process.env.NATIVE_EXPORT_OUT;

vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const config: Record<string, string | undefined> = {
	PLAYWRIGHT_WS_ENDPOINT: undefined,
	CHAT_GOTENBERG_URL: gotenberg,
	CHAT_DOCUMENTS_URL: documents,
	CHAT_DOCUMENTS_SECRET: process.env.TEST_DOCUMENTS_SECRET,
};
vi.mock("#lib/server/config.ts", () => ({ config }));

const { exportNativeDocument } = await import("./nativeExport");

const fixture = readFileSync(
	path.join(process.cwd(), "documents/tests/data/native-document.md"),
	"utf8"
);

const hasChromium = (() => {
	try {
		return existsSync(chromium.executablePath());
	} catch {
		return false;
	}
})();
let renderer: Awaited<ReturnType<typeof chromium.launchServer>> | undefined;
beforeAll(async () => {
	if (!hasChromium || (!gotenberg && !documents)) return;
	renderer = await chromium.launchServer();
	config.PLAYWRIGHT_WS_ENDPOINT = renderer.wsEndpoint();
}, 60_000);
afterAll(async () => {
	await renderer?.close();
});

/** How many pictures a PDF paints, read by the PDF reader of the test tools. */
async function paintedImages(pdf: Buffer): Promise<number> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
	let count = 0;
	for (let i = 1; i <= doc.numPages; i++) {
		const list = await (await doc.getPage(i)).getOperatorList();
		count += list.fnArray.filter(
			(fn: number) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject
		).length;
	}
	return count;
}

function keep(name: string, bytes: Buffer) {
	if (!out) return;
	mkdirSync(out, { recursive: true });
	writeFileSync(path.join(out, name), bytes);
}

/** The page count, from the page tree's own `/Count`. */
function pageCount(pdf: Buffer): number {
	const counts = [...pdf.toString("latin1").matchAll(/\/Count (\d+)/g)].map((m) => Number(m[1]));
	return Math.max(0, ...counts);
}

describe.skipIf(!gotenberg)("a native document as a print-quality PDF (Gotenberg)", () => {
	it("prints every feature of the fixture", async () => {
		const made = await exportNativeDocument({
			markdown: fixture,
			title: "Native fixture",
			format: "pdf",
		});
		expect(made.engine).toBe("gotenberg");
		expect(made.bytes.subarray(0, 5).toString()).toBe("%PDF-");
		expect(pageCount(made.bytes)).toBeGreaterThanOrEqual(2);
		keep("native-gotenberg.pdf", made.bytes);
	});

	it.skipIf(!hasChromium)(
		"prints the fixture's two diagrams as pictures beside its picture",
		async () => {
			const made = await exportNativeDocument({
				markdown: fixture,
				title: "Native fixture",
				format: "pdf",
			});
			expect(made.notes.filter((n) => /diagram/i.test(n))).toEqual([]);
			expect(await paintedImages(made.bytes)).toBeGreaterThanOrEqual(3);
		},
		60_000
	);

	it("keeps a diagram as source and says so when no renderer is deployed", async () => {
		const endpoint = config.PLAYWRIGHT_WS_ENDPOINT;
		config.PLAYWRIGHT_WS_ENDPOINT = "";
		try {
			const made = await exportNativeDocument({
				markdown: "```mermaid\ngraph TD\n  A --> B\n```\n",
				title: "T",
				format: "pdf",
			});
			expect(made.notes.join(" ")).toMatch(/diagram is shown as source/);
			expect(made.bytes.subarray(0, 5).toString()).toBe("%PDF-");
		} finally {
			config.PLAYWRIGHT_WS_ENDPOINT = endpoint;
		}
	});

	it("refuses a picture on the web, with the way out", async () => {
		await expect(
			exportNativeDocument({
				markdown: "![x](https://example.org/x.png)",
				title: "T",
				format: "pdf",
			})
		).rejects.toThrow(/never fetch pictures from the web/);
	});
});

describe.skipIf(!documents)(
	"a native document as Word and as the fallback PDF (document service)",
	() => {
		it("makes a .docx with real equations and check boxes", async () => {
			const made = await exportNativeDocument({
				markdown: fixture,
				title: "Native fixture",
				format: "docx",
			});
			expect(made.engine).toBe("documents");
			expect(made.bytes.subarray(0, 2).toString()).toBe("PK");
			expect(made.notes.join(" ")).not.toMatch(/LaTeX source/);
			keep("native.docx", made.bytes);
		});

		it.skipIf(!hasChromium)(
			"puts each diagram of the fixture in the .docx as a picture whose description is its source",
			async () => {
				const made = await exportNativeDocument({
					markdown: fixture,
					title: "Native fixture",
					format: "docx",
				});
				expect(made.notes.filter((n) => /diagram/i.test(n))).toEqual([]);
				const files = unzipSync(new Uint8Array(made.bytes));
				const xml = Buffer.from(files["word/document.xml"]).toString("utf8");
				const media = Object.keys(files).filter((n) => n.startsWith("word/media/"));
				expect(media.length).toBe(3); // the fixture's picture and its two diagrams
				const descriptions = [...xml.matchAll(/<wp:docPr [^>]*descr="([^"]*)"/g)].map((m) => m[1]);
				expect(
					descriptions.some((d) => d.startsWith("Diagram: graph TD A(Start) --&gt; B{Ready?}"))
				).toBe(true);
				expect(descriptions.some((d) => d.startsWith("Diagram: sequenceDiagram"))).toBe(true);
				// drawn, not left as text
				const text = [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
				expect(text).not.toContain("sequenceDiagram");
				keep("native-diagrams.docx", made.bytes);
			},
			60_000
		);

		it("keeps the diagrams as source with a note when no renderer is deployed", async () => {
			const endpoint = config.PLAYWRIGHT_WS_ENDPOINT;
			config.PLAYWRIGHT_WS_ENDPOINT = "";
			try {
				const made = await exportNativeDocument({
					markdown: fixture,
					title: "Native fixture",
					format: "docx",
				});
				expect(made.notes.join(" ")).toMatch(/2 diagrams are shown as source/);
				const xml = Buffer.from(
					unzipSync(new Uint8Array(made.bytes))["word/document.xml"]
				).toString("utf8");
				expect(xml).toContain("sequenceDiagram");
			} finally {
				config.PLAYWRIGHT_WS_ENDPOINT = endpoint;
			}
		});

		it("makes the fallback PDF when Gotenberg is not deployed", async () => {
			config.CHAT_GOTENBERG_URL = undefined;
			try {
				const made = await exportNativeDocument({
					markdown: fixture,
					title: "Native fixture",
					format: "pdf",
				});
				expect(made.engine).toBe("documents");
				expect(made.bytes.subarray(0, 5).toString()).toBe("%PDF-");
				if (hasChromium) expect(await paintedImages(made.bytes)).toBeGreaterThanOrEqual(3);
				keep("native-fallback.pdf", made.bytes);
			} finally {
				config.CHAT_GOTENBERG_URL = gotenberg;
			}
		});
	}
);
