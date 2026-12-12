import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { pdfBytes, realPng, tinyXlsx } from "./resultFilesFixtures";
import {
	saveResultFiles,
	safeFileName,
	MIN_BASE64_CHARS,
	MAX_INLINE_DOCUMENT_CHARS,
	extractionFor,
} from "./resultFiles";
import { localServerUrl } from "./localUrl";
import type { storeDeliverable } from "$lib/server/execution/deliverables";

vi.mock("$lib/server/logger", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const conversationId = new ObjectId();

function fakeStore() {
	const calls: Array<Parameters<typeof storeDeliverable>[0]> = [];
	const store = vi.fn(async (input: Parameters<typeof storeDeliverable>[0]) => {
		calls.push(input);
		return {
			ok: true as const,
			ref: { name: input.name, size: input.bytes.byteLength, sha256: "x".repeat(64) },
		};
	}) as unknown as typeof storeDeliverable;
	return { store, calls };
}

const ctx = (store: typeof storeDeliverable, args?: Record<string, unknown>) => ({
	conversationId,
	tool: "download_bytes",
	store,
	...(args ? { args } : {}),
});

describe("saveResultFiles", () => {
	it("keeps the other fields of a JSON result and replaces the base64 with a note", async () => {
		const xlsx = tinyXlsx();
		const b64 = xlsx.toString("base64");
		expect(b64.length).toBeGreaterThan(MIN_BASE64_CHARS);
		const { store, calls } = fakeStore();
		const out = await saveResultFiles(
			{
				text: JSON.stringify({
					name: "ore_guardia.xlsx",
					size: xlsx.length,
					contentType: "x",
					value: b64,
				}),
			},
			ctx(store)
		);
		const parsed = JSON.parse(out.text);
		expect(parsed.name).toBe("ore_guardia.xlsx");
		expect(parsed.size).toBe(xlsx.length);
		expect(parsed.value).toMatch(
			/^\[file saved to this conversation: ore_guardia\.xlsx \(\d+\.\d KB, Excel\); open it with doc_read\/look_doc or at \/mnt\/data\/ore_guardia\.xlsx in code\]$/
		);
		expect(out.text).not.toContain(b64.slice(0, 60));
		expect(calls).toHaveLength(1);
		expect(calls[0].mime).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
		expect(Buffer.compare(calls[0].bytes, xlsx)).toBe(0);
		expect(out.refs.map((r) => r.name)).toEqual(["ore_guardia.xlsx"]);
	});

	it("finds pdf and png by signature, in structured content, and stores the file once", async () => {
		const pdf = pdfBytes().toString("base64");
		const png = realPng().toString("base64");
		const { store, calls } = fakeStore();
		const out = await saveResultFiles(
			{
				text: JSON.stringify({ filename: "a.pdf", data: pdf }),
				structured: { filename: "a.pdf", data: pdf, nested: [{ title: "pic", image: png }] },
				content: [{ type: "text", text: JSON.stringify({ filename: "a.pdf", data: pdf }) }],
			},
			ctx(store)
		);
		expect(calls.map((c) => c.name)).toEqual(["a.pdf", "pic.png"]);
		expect(JSON.stringify(out)).not.toContain(pdf.slice(0, 80));
		expect(JSON.stringify(out)).not.toContain(png.slice(0, 80));
		expect(JSON.stringify(out.content)).toContain("file saved to this conversation: a.pdf");
		expect(out.refs).toHaveLength(2);
	});

	it("leaves base64-looking text without a file signature alone", async () => {
		const b64 = Buffer.from("just some words ".repeat(200)).toString("base64");
		const { store, calls } = fakeStore();
		const text = JSON.stringify({ blob: b64 });
		const out = await saveResultFiles({ text, structured: { blob: b64 } }, ctx(store));
		expect(out.text).toBe(text);
		expect(out.structured).toEqual({ blob: b64 });
		expect(calls).toHaveLength(0);
	});

	it("leaves a short value with a signature alone", async () => {
		const { store, calls } = fakeStore();
		const text = JSON.stringify({ v: realPng(8).toString("base64") });
		const out = await saveResultFiles({ text }, ctx(store));
		expect(out.text).toBe(text);
		expect(calls).toHaveLength(0);
	});

	it("names a file from the call's arguments, then file-<n>", async () => {
		const png = realPng().toString("base64");
		const { store, calls } = fakeStore();
		await saveResultFiles(
			{ text: JSON.stringify({ data: png }) },
			ctx(store, { fileName: "chart" })
		);
		expect(calls[0].name).toBe("chart.png");
		const second = fakeStore();
		const out = await saveResultFiles(
			{ text: JSON.stringify({ a: png, b: pdfBytes().toString("base64") }) },
			ctx(second.store)
		);
		expect(second.calls.map((c) => c.name)).toEqual(["file-1.png", "file-2.pdf"]);
		expect(out.text).toContain("/mnt/data/file-2.pdf");
	});

	it("saves a resource blob under its uri's name and the block without the blob", async () => {
		const bytes = Buffer.from("a,b\n1,2\n");
		const { store, calls } = fakeStore();
		const out = await saveResultFiles(
			{
				text: "",
				content: [
					{
						type: "resource",
						resource: {
							uri: "file:///drive/items/Q3%20numbers.csv",
							mimeType: "text/csv",
							blob: bytes.toString("base64"),
						},
					},
				],
			},
			ctx(store)
		);
		expect(calls[0].name).toBe("Q3 numbers.csv");
		expect(calls[0].mime).toBe("text/csv");
		expect(out.text).toContain("[file saved to this conversation: Q3 numbers.csv");
		expect(JSON.stringify(out.content)).not.toContain(bytes.toString("base64"));
		expect(JSON.stringify(out.content)).not.toContain('"blob"');
	});

	it("saves image and audio content as files with a note", async () => {
		const { store, calls } = fakeStore();
		const out = await saveResultFiles(
			{
				text: "done",
				content: [
					{ type: "text", text: "done" },
					{ type: "image", data: realPng(8).toString("base64"), mimeType: "image/png" },
					{
						type: "audio",
						data: Buffer.from("RIFFxxxxWAVE").toString("base64"),
						mimeType: "audio/wav",
					},
				],
			},
			ctx(store)
		);
		expect(calls.map((c) => c.name)).toEqual(["image-1.png", "audio-2.wav"]);
		expect(out.text.startsWith("done\n[file saved")).toBe(true);
		expect(JSON.stringify(out.content)).not.toContain("iVBOR");
	});

	it("does not store a file over the cap and says so", async () => {
		const { store, calls } = fakeStore();
		const head = pdfBytes().toString("base64").slice(0, 24);
		const huge = head + "A".repeat(70 * 1024 * 1024);
		const out = await saveResultFiles({ text: JSON.stringify({ data: huge }) }, ctx(store));
		expect(calls).toHaveLength(0);
		expect(out.text).toMatch(/larger than the 50 MB limit, so it was not saved/);
		expect(out.text.length).toBeLessThan(400);
	});

	it("falls back to a note when storing fails, without the base64", async () => {
		const png = realPng().toString("base64");
		const refused = vi.fn(async () => ({
			ok: false as const,
			status: 413 as const,
			error: "limit reached",
		})) as unknown as typeof storeDeliverable;
		const out = await saveResultFiles({ text: JSON.stringify({ data: png }) }, ctx(refused));
		expect(out.text).toContain("a file was returned but could not be saved: limit reached");
		expect(out.text).not.toContain(png.slice(0, 40));
		const thrown = vi.fn(async () => {
			throw new Error("mongo down");
		}) as unknown as typeof storeDeliverable;
		const out2 = await saveResultFiles({ text: JSON.stringify({ data: png }) }, ctx(thrown));
		expect(out2.text).toContain("could not be saved");
		expect(out2.text).not.toContain(png.slice(0, 40));
	});

	it("has no conversation to keep a file in: a note, no bytes", async () => {
		const png = realPng().toString("base64");
		const out = await saveResultFiles({ text: png }, { tool: "t" });
		expect(out.text).toContain("could not be saved");
		expect(out.text).not.toContain(png.slice(0, 40));
	});
});

describe("safeFileName", () => {
	it("keeps the last segment, drops control characters and leading dots", () => {
		expect(safeFileName("../../etc/passwd")).toBe("passwd");
		expect(safeFileName("..\\..\\win\\a.xlsx")).toBe("a.xlsx");
		expect(safeFileName(".hidden\u0000.pdf")).toBe("hidden.pdf");
		expect(safeFileName("../")).toBe("");
		expect(safeFileName(`${"x".repeat(300)}.pdf`)).toHaveLength(104);
	});
});

describe("documents the files connector returns (ADR 0138)", () => {
	const docResult = (name: string, bytes: Buffer, mime = "application/octet-stream") => ({
		text: "",
		content: [
			{
				type: "resource",
				resource: {
					uri: `file:///Documents/${name}`,
					mimeType: mime,
					blob: bytes.toString("base64"),
				},
			},
		],
	});
	const extractor = (text: string, ok = true) =>
		vi.fn(async () =>
			ok
				? { ok: true as const, text, pages: 1 }
				: {
						ok: false as const,
						kind: "reader_failed" as never,
						reason: "the reader refused it",
						status: 502,
					}
		);

	it("gives the model the text of a document in place of its bytes, and keeps the file reference", async () => {
		const { store } = fakeStore();
		const read = extractor("Quarterly summary\n\nRevenue grew.");
		const out = await saveResultFiles(docResult("Report.xlsx", tinyXlsx()), {
			...ctx(store),
			extract: { token: "tok", extractor: read as never },
		});
		expect(read).toHaveBeenCalledTimes(1);
		expect((read.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({
			filename: "Report.xlsx",
			mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			token: "tok",
		});
		expect(out.text).toContain("[file saved to this conversation: Report.xlsx");
		expect(out.text).toContain("Revenue grew.");
		expect(out.refs.map((r) => r.name)).toEqual(["Report.xlsx"]);
		expect(out.text).not.toContain(tinyXlsx().toString("base64").slice(0, 60));
	});

	it("reads a pdf too, and leaves a document it cannot read as the note with the reason", async () => {
		const { store } = fakeStore();
		const ok = await saveResultFiles(docResult("a.pdf", pdfBytes()), {
			...ctx(store),
			extract: { token: "tok", extractor: extractor("Page one") as never },
		});
		expect(ok.text).toContain("Page one");
		const failed = await saveResultFiles(docResult("b.pdf", pdfBytes()), {
			...ctx(store),
			extract: { token: "tok", extractor: extractor("", false) as never },
		});
		expect(failed.text).toContain("[file saved to this conversation: b.pdf");
		expect(failed.text).toContain("its text could not be read: the reader refused it");
		expect(failed.refs).toHaveLength(1);
	});

	it("puts text over the cap in a file of its own and shows a sample (ADR 0119)", async () => {
		const { store, calls } = fakeStore();
		const long = `START ${"word ".repeat(MAX_INLINE_DOCUMENT_CHARS / 4)}END`;
		const out = await saveResultFiles(docResult("Book.pdf", pdfBytes()), {
			...ctx(store),
			extract: { token: "tok", extractor: extractor(long) as never },
		});
		expect(out.text.length).toBeLessThan(MAX_INLINE_DOCUMENT_CHARS / 2);
		expect(out.text).toContain("START");
		expect(out.text).toContain("END");
		expect(out.text).toContain("/mnt/data/Book.pdf.txt");
		expect(calls.map((c) => c.name)).toEqual(["Book.pdf", "Book.pdf.txt"]);
		expect(out.refs.map((r) => r.name)).toEqual(["Book.pdf", "Book.pdf.txt"]);
	});

	it("reads nothing for another connector, without a token, or for a file that is not a document", async () => {
		const { store } = fakeStore();
		const read = extractor("text");
		const other = await saveResultFiles(docResult("a.pdf", pdfBytes()), ctx(store));
		expect(other.text).not.toContain("text of");
		const noToken = await saveResultFiles(docResult("a.pdf", pdfBytes()), {
			...ctx(store),
			extract: { extractor: read as never },
		});
		expect(noToken.text).not.toContain("text of");
		const png = await saveResultFiles(docResult("p.png", realPng()), {
			...ctx(store),
			extract: { token: "tok", extractor: read as never },
		});
		expect(png.text).toContain("file saved to this conversation: p.png");
		expect(read).not.toHaveBeenCalled();
	});

	it("applies to the desktop app's cerea-files connector only", () => {
		const url = (server: string) => localServerUrl("a".repeat(24), "b".repeat(24), server);
		expect(extractionFor({ url: url("cerea-files") }, "tok")).toEqual({ token: "tok" });
		expect(extractionFor({ url: url("notes") }, "tok")).toBeUndefined();
		expect(extractionFor({ url: "https://example.org/mcp" }, "tok")).toBeUndefined();
		expect(extractionFor(undefined, "tok")).toBeUndefined();
	});
});
