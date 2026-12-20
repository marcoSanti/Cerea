import { describe, it, expect } from "vitest";
import {
	bundlePage,
	PageFileTooLarge,
	PAGE_MAX_BYTES,
	PAGE_MAX_FILES,
	parseSrcset,
	resolvePageRef,
	summarizeNotLoaded,
	type PageFileReader,
} from "./pageBundle";

const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (s: string) => btoa(s);

/** A reader over an in-memory tree that records every path it was asked for. */
function tree(files: Record<string, string | Uint8Array>) {
	const asked: string[] = [];
	const read: PageFileReader = async (path, remaining) => {
		asked.push(path);
		const f = files[path];
		if (f === undefined) throw new Error("not found");
		const bytes = typeof f === "string" ? enc(f) : f;
		if (bytes.length > remaining) throw new PageFileTooLarge();
		return bytes;
	};
	return { read, asked };
}

describe("resolvePageRef", () => {
	const r = (ref: string, from = "site/index.html", root = "site") =>
		resolvePageRef(ref, from, root);

	it("resolves a relative path against the file that holds it, inside the page's folder", () => {
		expect(r("a.css")).toMatchObject({ kind: "local", path: "site/a.css" });
		expect(r("./img/a.png?v=2#x")).toMatchObject({
			kind: "local",
			path: "site/img/a.png",
			ref: "./img/a.png",
		});
		expect(r("../img/a.png", "site/css/main.css")).toMatchObject({
			kind: "local",
			path: "site/img/a.png",
		});
		expect(r("css/../a.css")).toMatchObject({ kind: "local", path: "site/a.css" });
		expect(r("my%20file.png")).toMatchObject({ kind: "local", path: "site/my file.png" });
	});

	it("keeps the page's folder as the ceiling", () => {
		for (const ref of [
			"../x.css",
			"a/../../x.css",
			"..",
			"%2e%2e/x.css",
			"a\\b.css",
			"%00",
			"%zz",
			".",
		]) {
			expect(r(ref).kind, ref).toBe("outside");
		}
		// from a deeper file, still not above the page's folder
		expect(r("../../x.css", "site/css/main.css").kind).toBe("outside");
	});

	it("takes a page at the workspace root, whose folder is the whole workspace", () => {
		expect(resolvePageRef("a/b.css", "index.html", "")).toMatchObject({ path: "a/b.css" });
		expect(resolvePageRef("../b.css", "index.html", "").kind).toBe("outside");
	});

	it("never reads an absolute, protocol-relative or URL reference, and ignores what is already inline", () => {
		for (const ref of [
			"/etc/passwd",
			"//cdn.x/a.js",
			"https://x/a.js",
			"http://x/a.js",
			"file:///etc/passwd",
			"ftp://x",
			"C:\\x",
		]) {
			expect(r(ref).kind, ref).toBe("external");
		}
		for (const ref of [
			"",
			"#top",
			"data:image/png;base64,AA",
			"blob:x",
			"javascript:void(0)",
			"mailto:a@b",
		]) {
			expect(r(ref).kind, ref).toBe("ignore");
		}
	});
});

describe("bundlePage", () => {
	it("inlines a stylesheet, a script and an image the page names", async () => {
		const { read, asked } = tree({
			"site/s.css": "body{color:red}",
			"site/app.js": "var x=1;",
			"site/p.png": "PNG",
		});
		const out = await bundlePage(
			`<html><head><link rel="stylesheet" href="s.css" media="print"><script src="app.js" type="text/javascript"></script></head><body><img alt="a" src="p.png"></body></html>`,
			"site/index.html",
			read
		);
		expect(out.html).toContain(`<style media="print">body{color:red}</style>`);
		expect(out.html).toContain(`<script type="text/javascript">var x=1;</script>`);
		expect(out.html).toContain(`src="data:image/png;base64,${b64("PNG")}"`);
		expect(out.html).not.toContain("s.css");
		expect(out.loaded).toBe(3);
		expect(out.bytes).toBe(15 + 8 + 3);
		expect(out.notLoaded).toEqual([]);
		expect(asked.sort()).toEqual(["site/app.js", "site/p.png", "site/s.css"]);
	});

	it("rewrites CSS url() and @import relative to the CSS file, to any depth", async () => {
		const { read } = tree({
			"site/css/main.css": `@import "base.css"; @import url('./theme/dark.css') screen; a{background:url(../img/bg.png)} @font-face{src:url("f.woff2") format("woff2")}`,
			"site/css/base.css": `h1{background:url(i.gif)}`,
			"site/css/theme/dark.css": `p{background:url(../d.svg)}`,
			"site/css/i.gif": "GIF",
			"site/css/f.woff2": "FONT",
			"site/img/bg.png": "BG",
			"site/css/d.svg": "<svg/>",
		});
		const out = await bundlePage(
			`<link rel=stylesheet href=css/main.css>`,
			"site/index.html",
			read
		);
		expect(out.notLoaded).toEqual([]);
		expect(out.html).toContain(`h1{background:url("data:image/gif;base64,${b64("GIF")}")}`);
		expect(out.html).toContain(
			`@media screen{p{background:url("data:image/svg+xml;base64,${b64("<svg/>")}")}}`
		);
		expect(out.html).toContain(`url("data:image/png;base64,${b64("BG")}")`);
		expect(out.html).toContain(`url("data:font/woff2;base64,${b64("FONT")}") format("woff2")`);
		expect(out.html).not.toContain("@import");
	});

	it("survives an @import cycle and a runaway chain", async () => {
		const files: Record<string, string> = {
			"a.css": `@import "b.css"; a{}`,
			"b.css": `@import "a.css"; b{}`,
		};
		for (let i = 0; i < 12; i++) files[`c${i}.css`] = `@import "c${i + 1}.css"; .c${i}{}`;
		const out = await bundlePage(
			`<link rel=stylesheet href=a.css><link rel=stylesheet href=c0.css>`,
			"index.html",
			tree(files).read
		);
		expect(out.html).toContain("b{}");
		expect(out.html).toContain(".c0{}");
		expect(out.html).toContain(".c7{}");
		expect(out.html).not.toContain(".c9{}");
	});

	it("inlines <style> and style-attribute urls, <source>, <video poster>, srcset and svg <image>", async () => {
		const { read } = tree({
			"a.png": "A",
			"b.png": "B",
			"c.webp": "C",
			"v.mp4": "V",
			"p.jpg": "P",
			"i.png": "I",
		});
		const out = await bundlePage(
			`<style>.x{background:url(a.png)}</style><div style="background: url('b.png')"></div>` +
				`<picture><source srcset="c.webp 1x, a.png 2x" type="image/webp"><img src="b.png" srcset="a.png, c.webp 2x"></picture>` +
				`<video poster="p.jpg"><source src="v.mp4" type="video/mp4"></video><svg><image href="i.png"/></svg>`,
			"index.html",
			read
		);
		expect(out.notLoaded).toEqual([]);
		expect(out.html).not.toMatch(/\b(?:a|b|c|i)\.(?:png|webp)|p\.jpg|v\.mp4/);
		expect(out.html).toContain(
			`data:image/webp;base64,${b64("C")} 1x, data:image/png;base64,${b64("A")} 2x`
		);
		expect(out.html).toContain(`data:video/mp4;base64,${b64("V")}`);
		// each file is read once however often it is named
		expect(out.loaded).toBe(6);
	});

	it("moves a deferred script to the end of the page, keeps modules and drops integrity", async () => {
		const { read } = tree({ "d.js": "D();", "m.js": "M();" });
		const out = await bundlePage(
			`<head><script defer src="d.js" integrity="sha384-x" crossorigin></script><script type="module" src="m.js"></script></head><body><p>hi</p></body>`,
			"index.html",
			read
		);
		expect(out.html).toBe(
			`<head><script type="module">M();</script></head><body><p>hi</p><script>D();</script></body>`
		);
	});

	it("keeps a closing script tag in a file from ending the inline script", async () => {
		const out = await bundlePage(
			`<script src="a.js"></script>`,
			"index.html",
			tree({ "a.js": `var s="</script><b>";` }).read
		);
		expect(out.html).toBe(`<script>var s="<\\/script><b>";</script>`);
	});

	it("leaves the page's own comments and scripts alone", async () => {
		const html = `<!-- <img src="x.png"> --><script>var t='<img src="y.png">';</script>`;
		const { read, asked } = tree({});
		expect((await bundlePage(html, "index.html", read)).html).toBe(html);
		expect(asked).toEqual([]);
	});

	it("never asks the reader for an absolute, external or escaping reference, and lists them", async () => {
		const { read, asked } = tree({ "site/ok.css": "x{}" });
		const out = await bundlePage(
			`<link rel=stylesheet href="ok.css"><link rel=stylesheet href="/abs.css"><img src="//cdn.x/a.png"><img src="https://x.y/b.png"><img src="../secret.png"><script src="../../x.js"></script><img src="data:image/gif;base64,R0">`,
			"site/index.html",
			read
		);
		expect(asked).toEqual(["site/ok.css"]);
		expect(out.notLoaded).toEqual([
			{ ref: "/abs.css", reason: "external" },
			{ ref: "//cdn.x/a.png", reason: "external" },
			{ ref: "https://x.y/b.png", reason: "external" },
			{ ref: "../secret.png", reason: "outside" },
			{ ref: "../../x.js", reason: "outside" },
		]);
		expect(out.html).toContain(`src="../secret.png"`);
		expect(out.html).toContain(`src="data:image/gif;base64,R0"`);
	});

	it("does not call a CDN the preview's CSP allows for scripts and styles 'not loaded'", async () => {
		const out = await bundlePage(
			`<script src="https://cdn.tailwindcss.com"></script><script src="https://unpkg.com/react@18/umd/react.js"></script><script src="https://evil.example/x.js"></script><link rel=stylesheet href="https://cdn.tailwindcss.com/x.css"><img src="https://cdn.jsdelivr.net/a.png">`,
			"index.html",
			tree({}).read
		);
		expect(out.notLoaded.map((n) => n.ref)).toEqual([
			"https://evil.example/x.js",
			"https://cdn.jsdelivr.net/a.png",
		]);
	});

	it("lists what the machine refuses or cannot find, and leaves the tag as it was", async () => {
		const out = await bundlePage(
			`<link rel=stylesheet href=gone.css><img src=".env">`,
			"index.html",
			tree({}).read
		);
		expect(out.notLoaded).toEqual([
			{ ref: "gone.css", reason: "refused" },
			{ ref: ".env", reason: "refused" },
		]);
		expect(out.html).toContain(`href=gone.css`);
	});

	it("stops at 64 files, in reading order, and says which were left out", async () => {
		const files: Record<string, string> = {};
		let html = "";
		for (let i = 0; i < PAGE_MAX_FILES + 3; i++) {
			files[`i${i}.png`] = "x";
			html += `<img src="i${i}.png">`;
		}
		const out = await bundlePage(html, "index.html", tree(files).read);
		expect(out.loaded).toBe(PAGE_MAX_FILES);
		expect(out.notLoaded).toEqual([
			{ ref: "i64.png", reason: "limit" },
			{ ref: "i65.png", reason: "limit" },
			{ ref: "i66.png", reason: "limit" },
		]);
	});

	it("stops at 16 MiB in total, counting a repeated file once", async () => {
		const big = new Uint8Array(PAGE_MAX_BYTES / 2 - 1);
		const { read, asked } = tree({
			"a.bin": big,
			"b.bin": big,
			"c.bin": new Uint8Array(1),
			"d.bin": big,
		});
		const out = await bundlePage(
			`<img src=a.bin><img src=a.bin><img src=b.bin><img src=c.bin><img src=d.bin>`,
			"index.html",
			read
		);
		expect(out.loaded).toBe(3);
		expect(out.bytes).toBe(2 * big.length + 1);
		expect(out.notLoaded).toEqual([{ ref: "d.bin", reason: "limit" }]);
		expect(asked.filter((p) => p === "a.bin")).toHaveLength(1);
	});

	it("takes a reader that returns more than the room it was given as past the bound", async () => {
		const out = await bundlePage(`<img src=a.bin>`, "index.html", async () => new Uint8Array(100), {
			maxBytes: 50,
		});
		expect(out.notLoaded).toEqual([{ ref: "a.bin", reason: "limit" }]);
	});

	it("reads no script of a deck, and says so", async () => {
		const { read, asked } = tree({ "s.css": "h2{}", "a.png": "A", "d.js": "x" });
		const out = await bundlePage(
			`<section><img src="a.png"></section><link rel=stylesheet href=s.css><script src="d.js"></script>`,
			"index.html",
			read,
			{ deck: true }
		);
		expect(asked.sort()).toEqual(["a.png", "s.css"]);
		expect(out.notLoaded).toEqual([{ ref: "d.js", reason: "script" }]);
		expect(out.html).toContain(`<script src="d.js"></script>`);
	});

	it("returns a page with no references unchanged", async () => {
		const html = `<!doctype html><title>t</title><h1 class="a">Hello</h1><a href="other.html">x</a>`;
		const out = await bundlePage(html, "index.html", tree({}).read);
		expect(out.html).toBe(html);
		expect(out.loaded).toBe(0);
	});
});

describe("parseSrcset", () => {
	it("keeps a data: URL's comma inside the URL", () => {
		expect(parseSrcset("a.png 1x, data:image/png;base64,AA== 2x,b.png")).toEqual([
			{ url: "a.png", descriptor: "1x" },
			{ url: "data:image/png;base64,AA==", descriptor: "2x" },
			{ url: "b.png", descriptor: "" },
		]);
	});
});

describe("summarizeNotLoaded", () => {
	it("names the first few once each, and counts the rest", () => {
		expect(summarizeNotLoaded(["a", "b", "a", "c", "d", "e", "f"])).toEqual({
			files: "a, b, c, d",
			more: 2,
		});
		expect(summarizeNotLoaded([])).toEqual({ files: "", more: 0 });
		expect(summarizeNotLoaded(["x".repeat(100)]).files).toHaveLength(60);
	});
});
