import { PREVIEW_CSP } from "#lib/utils/previewSrcdoc.ts";

/**
 * Pages with their files (ADR 0150 item 2). A page an agent showed names the
 * stylesheets, scripts, images and fonts beside it by relative path, and the
 * preview frame has no network and no origin to resolve them against. This
 * reads those files, in the shown file's folder and below, and inlines them
 * into the one document the panel frames: text as `<style>` / `<script>`,
 * binaries as `data:` URLs, CSS `url()` and `@import` resolved relative to the
 * CSS file that holds them.
 *
 * Pure: the caller passes a reader (the computer's `files.*`, under its policy
 * and deny list), so nothing here knows about the store, the network or the DOM.
 * The reader is the only way a file is reached, and a reference that is
 * absolute, protocol-relative, a URL, or leaves the page's folder is never
 * passed to it. `fetch` and XHR are not served: they are code, not references.
 *
 * Bounded: at most `PAGE_MAX_FILES` files and `PAGE_MAX_BYTES` bytes in total
 * per page (a file counts once however often it is named). What is left out is
 * returned, so the panel can say which files did not load. The preview's
 * sandbox and CSP are unchanged and are what holds, not this module.
 */
export const PAGE_MAX_FILES = 64;
export const PAGE_MAX_BYTES = 16 << 20;
/** `@import` chains deeper than this are not followed. */
const MAX_IMPORT_DEPTH = 8;

/** Thrown by a reader for a file over the room left: it counts as past the bound, not as refused. */
export class PageFileTooLarge extends Error {
	constructor() {
		super("too large");
		this.name = "PageFileTooLarge";
	}
}

/**
 * Reads one file of the page's tree, by a workspace-relative `/`-separated
 * path, with at most `remaining` bytes of room left in the page's budget. It
 * throws when the file cannot be read (gone, denied by the computer, offline);
 * `PageFileTooLarge` when it is over `remaining`.
 */
export type PageFileReader = (path: string, remaining: number) => Promise<Uint8Array>;

export type NotLoadedReason = "external" | "outside" | "refused" | "limit" | "script";

export interface NotLoaded {
	/** The reference as the page wrote it (without query or fragment), or the path when it is local. */
	ref: string;
	reason: NotLoadedReason;
}

export interface PageBundle {
	/** The page with its files inlined. */
	html: string;
	/** Files read, and their bytes. */
	loaded: number;
	bytes: number;
	notLoaded: NotLoaded[];
}

export interface BundleOptions {
	/**
	 * An HTML deck (slides): the engine is Cerea's and a deck's own scripts are
	 * stripped, so `<script src>` is not read.
	 */
	deck?: boolean;
	maxFiles?: number;
	maxBytes?: number;
}

const MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	apng: "image/apng",
	bmp: "image/bmp",
	ico: "image/x-icon",
	svg: "image/svg+xml",
	woff: "font/woff",
	woff2: "font/woff2",
	ttf: "font/ttf",
	otf: "font/otf",
	eot: "application/vnd.ms-fontobject",
	mp4: "video/mp4",
	webm: "video/webm",
	ogv: "video/ogg",
	mov: "video/quicktime",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	oga: "audio/ogg",
	m4a: "audio/mp4",
	flac: "audio/flac",
	vtt: "text/vtt",
	json: "application/json",
	wasm: "application/wasm",
};

function mimeOf(path: string): string {
	const name = path.split("/").pop() ?? "";
	const dot = name.lastIndexOf(".");
	return (dot > 0 && MIME[name.slice(dot + 1).toLowerCase()]) || "application/octet-stream";
}

function base64(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(out);
}

/** The hosts the preview's CSP lets a script or stylesheet come from: not "not loaded". */
function cspHosts(directive: string): string[] {
	const m = new RegExp(`(?:^|;)\\s*${directive}\\s+([^;]*)`).exec(PREVIEW_CSP);
	return (m?.[1] ?? "").split(/\s+/).filter((t) => t.startsWith("https://"));
}
const SCRIPT_HOSTS = cspHosts("script-src");
const STYLE_HOSTS = cspHosts("style-src");

type Context = "script" | "style" | "other";

type Ref =
	| { kind: "ignore" }
	| { kind: "external"; ref: string }
	| { kind: "outside"; ref: string }
	| { kind: "local"; ref: string; path: string };

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/**
 * Where a reference written in the file `fromFile` points, if it stays in the
 * page's tree: `rootDir` (the shown file's folder) and below. Pure and total:
 * the confinement lives here, before any read.
 */
export function resolvePageRef(raw: string, fromFile: string, rootDir: string): Ref {
	const ref = raw.trim();
	if (!ref || ref.startsWith("#")) return { kind: "ignore" };
	if (/^(?:data|blob|about|javascript|mailto|tel):/i.test(ref)) return { kind: "ignore" };
	const bare = ref.split(/[?#]/)[0];
	if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(ref)) return { kind: "external", ref: bare };
	if (ref.includes("\\") || ref.includes("\0")) return { kind: "outside", ref: bare };
	let decoded: string;
	try {
		decoded = decodeURIComponent(bare);
	} catch {
		return { kind: "outside", ref: bare };
	}
	if (!decoded || decoded.includes("\0") || decoded.includes("\\")) {
		return { kind: "outside", ref: bare };
	}
	const stack = dirOf(fromFile).split("/").filter(Boolean);
	for (const seg of decoded.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") {
			if (!stack.pop()) return { kind: "outside", ref: bare };
		} else stack.push(seg);
	}
	const root = rootDir.split("/").filter(Boolean);
	const inTree = stack.length > root.length && root.every((s, i) => stack[i] === s);
	if (!inTree) return { kind: "outside", ref: bare };
	return { kind: "local", ref: bare, path: stack.join("/") };
}

/** One call per page: read what it names and inline it. */
export async function bundlePage(
	html: string,
	pagePath: string,
	read: PageFileReader,
	options: BundleOptions = {}
): Promise<PageBundle> {
	return new Bundler(pagePath, read, options).run(html);
}

type Slot = Uint8Array | NotLoadedReason;

class Bundler {
	#files = 0;
	#bytes = 0;
	#cache = new Map<string, Slot>();
	#notLoaded = new Map<string, NotLoaded>();
	#deferred: string[] = [];
	#root: string;

	constructor(
		private page: string,
		private read: PageFileReader,
		private options: BundleOptions
	) {
		this.#root = dirOf(page);
	}

	async run(html: string): Promise<PageBundle> {
		let out = await this.#html(html);
		if (this.#deferred.length) {
			const tail = this.#deferred.join("\n");
			const at = out.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
			out = at >= 0 ? out.slice(0, at) + tail + out.slice(at) : out + tail;
		}
		return {
			html: out,
			loaded: this.#files,
			bytes: this.#bytes,
			notLoaded: [...this.#notLoaded.values()],
		};
	}

	#skip(ref: string, reason: NotLoadedReason) {
		if (!this.#notLoaded.has(ref)) this.#notLoaded.set(ref, { ref, reason });
	}

	/** The bytes a reference names, or undefined (and noted) when it is not loaded. */
	async #fetch(raw: string, fromFile: string, ctx: Context): Promise<Uint8Array | undefined> {
		const r = resolvePageRef(raw, fromFile, this.#root);
		if (r.kind === "ignore") return undefined;
		if (r.kind === "external") {
			// A CDN the preview's CSP lets a script or stylesheet come from still loads there.
			const hosts = ctx === "script" ? SCRIPT_HOSTS : ctx === "style" ? STYLE_HOSTS : [];
			if (!hosts.some((h) => r.ref.startsWith(`${h}/`) || r.ref === h)) {
				this.#skip(r.ref, "external");
			}
			return undefined;
		}
		if (r.kind === "outside") {
			this.#skip(r.ref, "outside");
			return undefined;
		}
		let slot = this.#cache.get(r.path);
		if (slot === undefined) {
			slot = await this.#load(r.path);
			this.#cache.set(r.path, slot);
		}
		if (typeof slot === "string") {
			this.#skip(r.path, slot);
			return undefined;
		}
		return slot;
	}

	async #load(path: string): Promise<Slot> {
		const max = this.options.maxFiles ?? PAGE_MAX_FILES;
		const room = (this.options.maxBytes ?? PAGE_MAX_BYTES) - this.#bytes;
		if (this.#files >= max) return "limit";
		let bytes: Uint8Array;
		try {
			bytes = await this.read(path, room);
		} catch (err) {
			return err instanceof PageFileTooLarge ? "limit" : "refused";
		}
		if (bytes.length > room) return "limit";
		this.#files++;
		this.#bytes += bytes.length;
		return bytes;
	}

	async #text(raw: string, fromFile: string, ctx: Context) {
		const bytes = await this.#fetch(raw, fromFile, ctx);
		if (!bytes) return undefined;
		return { text: new TextDecoder().decode(bytes), path: this.#pathOf(raw, fromFile) };
	}

	#pathOf(raw: string, fromFile: string): string {
		const r = resolvePageRef(raw, fromFile, this.#root);
		return r.kind === "local" ? r.path : fromFile;
	}

	async #dataUrl(raw: string, fromFile: string): Promise<string | undefined> {
		const bytes = await this.#fetch(raw, fromFile, "other");
		if (!bytes) return undefined;
		return `data:${mimeOf(this.#pathOf(raw, fromFile))};base64,${base64(bytes)}`;
	}

	// --- CSS ---------------------------------------------------------------

	async #css(css: string, file: string, chain: string[]): Promise<string> {
		const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
		const pattern =
			/@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')([^;{}]*);?|url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s][^)]*?))\s*\)/gi;
		return replaceAsync(source, pattern, async (m) => {
			const importRef = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
			if (importRef !== undefined) {
				const cond = (m[6] ?? "").trim();
				if (chain.length >= MAX_IMPORT_DEPTH) {
					this.#skip(importRef.split(/[?#]/)[0], "refused");
					return m[0];
				}
				const path = this.#pathOf(importRef, file);
				if (chain.includes(path)) return ""; // a cycle: the rule is already in
				const got = await this.#text(importRef, file, "style");
				if (!got) return m[0];
				const inner = await this.#css(got.text, got.path, [...chain, file]);
				return cond && !/^(?:layer|supports)\b/i.test(cond) ? `@media ${cond}{${inner}}` : inner;
			}
			const ref = m[7] ?? m[8] ?? m[9] ?? "";
			const data = await this.#dataUrl(ref, file);
			return data ? `url("${data}")` : m[0];
		});
	}

	// --- HTML --------------------------------------------------------------

	async #html(html: string): Promise<string> {
		const q = `(?:"[^"]*"|'[^']*'|[^>"'])*`;
		const pattern = new RegExp(
			`<!--[\\s\\S]*?-->|<script\\b${q}>[\\s\\S]*?<\\/script\\s*>|<style\\b${q}>[\\s\\S]*?<\\/style\\s*>|<([a-zA-Z][\\w:-]*)\\b${q}>`,
			"g"
		);
		return replaceAsync(html, pattern, async (m) => {
			const whole = m[0];
			if (whole.startsWith("<!--")) return whole;
			const lower = whole.slice(0, 8).toLowerCase();
			if (lower.startsWith("<script")) return this.#script(whole);
			if (lower.startsWith("<style")) return this.#styleElement(whole);
			const tag = (m[1] ?? "").toLowerCase();
			if (tag === "link") return this.#link(whole);
			return this.#attrs(whole, tag);
		});
	}

	async #script(whole: string): Promise<string> {
		const open = /^<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i.exec(whole)?.[0] ?? "";
		const src = attrValue(open, "src");
		if (src === undefined) return whole;
		if (this.options.deck) {
			// Not read, though a relative one is said not to be loaded; a CDN one is
			// the CSP's business as everywhere.
			const r = resolvePageRef(src, this.page, this.#root);
			if (r.kind !== "ignore") this.#skip(r.kind === "local" ? r.path : r.ref, "script");
			return whole;
		}
		const got = await this.#text(src, this.page, "script");
		if (!got) return whole;
		const attrs = dropAttrs(open.slice("<script".length, -1), ["src", "integrity", "crossorigin"]);
		const body = got.text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
		// An external script with defer runs after the document is parsed; inline, it would run
		// where it stands, so it moves to the end of the page. Modules are deferred already.
		const isModule = /\btype\s*=\s*["']?module\b/i.test(attrs);
		const deferred = !isModule && /(?:^|\s)defer(?:\s|=|$)/i.test(attrs);
		const block = `<script${dropAttrs(attrs, ["defer", "async"])}>${body}</script>`;
		if (deferred) {
			this.#deferred.push(block);
			return "";
		}
		return block;
	}

	async #styleElement(whole: string): Promise<string> {
		const m = /^(<style\b(?:"[^"]*"|'[^']*'|[^>"'])*>)([\s\S]*?)(<\/style\s*>)$/i.exec(whole);
		if (!m) return whole;
		const css = (await this.#css(m[2], this.page, [])).replace(/<\/style/gi, "<\\/style");
		return m[1] + css + m[3];
	}

	async #link(whole: string): Promise<string> {
		const rel = attrValue(whole, "rel") ?? "";
		const href = attrValue(whole, "href");
		if (href === undefined || !/(?:^|\s)stylesheet(?:\s|$)/i.test(rel)) return whole;
		const got = await this.#text(href, this.page, "style");
		if (!got) return whole;
		const css = (await this.#css(got.text, got.path, [])).replace(/<\/style/gi, "<\\/style");
		const media = attrValue(whole, "media");
		return `<style${media ? ` media="${media.replace(/"/g, "&quot;")}"` : ""}>${css}</style>`;
	}

	/** The src/poster/srcset/href attributes of media tags, and any tag's style attribute. */
	async #attrs(whole: string, tag: string): Promise<string> {
		const urlAttrs = URL_ATTRS[tag] ?? [];
		const pattern = new RegExp(
			`(\\s)(${[...urlAttrs, "style"].map(escapeRe).join("|")})(\\s*=\\s*)(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
			"gi"
		);
		return replaceAsync(whole, pattern, async (m) => {
			const name = m[2].toLowerCase();
			const value = m[4] ?? m[5] ?? m[6] ?? "";
			let next: string;
			if (name === "style") next = await this.#css(decodeEntities(value), this.page, []);
			else if (name === "srcset") next = await this.#srcset(value);
			else next = (await this.#dataUrl(decodeEntities(value), this.page)) ?? value;
			if (next === value) return m[0];
			return `${m[1]}${m[2]}${m[3]}"${next.replace(/"/g, "&quot;")}"`;
		});
	}

	async #srcset(value: string): Promise<string> {
		const out: string[] = [];
		for (const c of parseSrcset(value)) {
			const data = await this.#dataUrl(decodeEntities(c.url), this.page);
			out.push(`${data ?? c.url}${c.descriptor ? ` ${c.descriptor}` : ""}`);
		}
		return out.join(", ");
	}
}

const URL_ATTRS: Record<string, string[]> = {
	img: ["src", "srcset"],
	source: ["src", "srcset"],
	video: ["src", "poster"],
	audio: ["src"],
	track: ["src"],
	input: ["src"],
	image: ["href", "xlink:href"],
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function decodeEntities(s: string): string {
	return s
		.replace(/&amp;/g, "&")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'");
}

/** The value of an attribute in an opening tag, or undefined. */
function attrValue(tag: string, name: string): string | undefined {
	const m = new RegExp(
		`[\\s"'/]${escapeRe(name)}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+)))?(?=[\\s/>]|$)`,
		"i"
	).exec(tag.replace(/^<[\w:-]+/, " "));
	if (!m) return undefined;
	return decodeEntities(m[1] ?? m[2] ?? m[3] ?? "");
}

/** The attribute text of a tag with the named attributes taken out. */
function dropAttrs(attrs: string, names: string[]): string {
	let out = attrs;
	for (const name of names) {
		out = out.replace(
			new RegExp(
				`\\s${escapeRe(name)}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?(?=[\\s/>]|$)`,
				"gi"
			),
			""
		);
	}
	return out;
}

/** A `srcset` value as its candidates (the URL may hold a comma, as a data: URL does). */
export function parseSrcset(value: string): { url: string; descriptor: string }[] {
	const out: { url: string; descriptor: string }[] = [];
	let i = 0;
	const n = value.length;
	while (i < n) {
		while (i < n && /[\s,]/.test(value[i])) i++;
		if (i >= n) break;
		let j = i;
		while (j < n && !/\s/.test(value[j])) j++;
		let url = value.slice(i, j);
		i = j;
		let descriptor = "";
		if (url.endsWith(",")) url = url.replace(/,+$/, "");
		else {
			let depth = 0;
			j = i;
			while (j < n && !(value[j] === "," && depth === 0)) {
				if (value[j] === "(") depth++;
				else if (value[j] === ")") depth = Math.max(0, depth - 1);
				j++;
			}
			descriptor = value.slice(i, j).trim();
			i = j + 1;
		}
		if (url) out.push({ url, descriptor });
	}
	return out;
}

/** String.replace with an async replacer, run in order so the bounds fall in reading order. */
async function replaceAsync(
	source: string,
	pattern: RegExp,
	replacer: (m: RegExpExecArray) => Promise<string>
): Promise<string> {
	let out = "";
	let last = 0;
	const re = new RegExp(
		pattern.source,
		pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
	);
	for (let m = re.exec(source); m; m = re.exec(source)) {
		out += source.slice(last, m.index) + (await replacer(m));
		last = m.index + m[0].length;
		if (m[0].length === 0) re.lastIndex++;
	}
	return out + source.slice(last);
}

/**
 * The not-loaded list as the panel words it: the first few names, and how many
 * more. One name per reference, however often the page names it.
 */
export function summarizeNotLoaded(
	refs: readonly string[],
	max = 4
): { files: string; more: number } {
	const names = [...new Set(refs.map((r) => (r.length > 60 ? `${r.slice(0, 59)}…` : r)))];
	return { files: names.slice(0, max).join(", "), more: Math.max(0, names.length - max) };
}
