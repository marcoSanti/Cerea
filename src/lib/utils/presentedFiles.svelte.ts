import {
	CodeApiError,
	readWorkspaceFile,
	statWorkspaceFile,
	workspaceFileDownloadUrl,
} from "#lib/codeApi.ts";
import { isHtmlDeck } from "#lib/utils/artifacts.ts";
import { fetchWithinCap, OverCapError } from "#lib/utils/execution/files.ts";
import {
	bundlePage,
	PAGE_BUNDLE_MS,
	PAGE_MAX_BYTES,
	PageFileTooLarge,
	type PageFileReader,
} from "#lib/utils/pageBundle.ts";
import type { PresentedLive } from "#lib/utils/presentedArtifacts.ts";
import {
	artifactKindOfPresented,
	PRESENTED_TEXT_MAX,
	type PresentedFile,
} from "#lib/utils/presentedFile.ts";

/** Distinct shown paths whose text is read ahead; the rest are read when opened. */
const READ_AHEAD = 8;
/** How many of a page's files are fetched at once. */
const FETCH_CONCURRENCY = 4;
/** Asset bytes kept so reopening a page does not download unchanged files again. */
const ASSET_CACHE_BYTES = 32 << 20;
const ASSET_CACHE_ENTRY_BYTES = 4 << 20;

/** At most `n` of the calls made through it run at once. */
function limiter(n: number) {
	let active = 0;
	const queue: (() => void)[] = [];
	return <T>(fn: () => Promise<T>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			const run = () => {
				active++;
				fn()
					.then(resolve, reject)
					.finally(() => {
						active--;
						queue.shift()?.();
					});
			};
			if (active < n) run();
			else queue.push(run);
		});
}

/**
 * The computer's current word on the files an agent showed in one session:
 * each one's state (still there, gone, unreadable), its current revision and,
 * for a page or document, its current text. Everything is read from the
 * computer by `files.stat` / `files.read` when the transcript shows the card
 * (or the panel opens), never kept by the chat: the file's bytes are not part
 * of the transcript, only its name.
 *
 * Only the text is read ahead. A page is bundled with its files when the panel
 * opens it (and again whenever an opened page changes): the files it names are
 * downloaded then, four at a time, and kept by path and revision for as long as
 * the store lives, so opening it again downloads only what changed.
 */
export class PresentedFilesStore {
	live = $state<Record<string, PresentedLive | undefined>>({});
	#deviceId: string;
	#workspaceId: string;
	#seen = new Map<string, string>(); // path -> revision last looked up for
	#inflight = new Map<string, Promise<void>>();
	/** A page's own text as read, so bundling it again reads only the files it names. */
	#raw = new Map<string, { revision: string; text: string }>();
	/** A page's files by path and revision (oldest first, bounded). */
	#assets = new Map<string, { revision: string; bytes: Uint8Array }>();
	#assetBytes = 0;

	constructor(deviceId: string, workspaceId: string) {
		this.#deviceId = deviceId;
		this.#workspaceId = workspaceId;
	}

	/** Look up what a transcript names: one stat per distinct path, text for the most recent. */
	async sync(shown: PresentedFile[]): Promise<void> {
		const latest = new Map<string, PresentedFile>();
		for (const p of shown) latest.set(p.path, p);
		const paths = [...latest.values()];
		const ahead = new Set(
			paths
				.filter((p) => artifactKindOfPresented(p.kind) && p.size <= PRESENTED_TEXT_MAX)
				.slice(-READ_AHEAD)
				.map((p) => p.path)
		);
		await Promise.all(
			paths.map((p) =>
				this.#lookup(p, {
					text: ahead.has(p.path),
					// A page that was opened stays bundled when the file changes under it.
					bundle: this.live[p.path]?.previewHtml !== undefined,
					force: false,
				})
			)
		);
	}

	/** Look the file up again (the panel opened): a changed file is read anew, a page bundled. */
	async refresh(p: PresentedFile): Promise<void> {
		await this.#lookup(p, {
			text: artifactKindOfPresented(p.kind) !== undefined,
			bundle: true,
			force: true,
		});
	}

	async #lookup(
		p: PresentedFile,
		o: { text: boolean; bundle: boolean; force: boolean }
	): Promise<void> {
		const key = p.path;
		const pending = this.#inflight.get(key);
		if (pending) {
			// A look-up already under way is enough, unless this one asks to start over:
			// then it follows it (a panel that opens mid-sync still gets its bundle).
			if (!o.force) return;
			await pending;
		}
		const known = this.live[key];
		const wantsText = o.text && known?.state === "ok" && known.text === undefined;
		// Seen this revision of the shown call and needing nothing more: nothing to ask.
		if (!o.force && known && !wantsText && this.#seen.get(key) === p.revision) return;
		const run = this.#load(p, o);
		this.#inflight.set(key, run);
		try {
			await run;
		} finally {
			if (this.#inflight.get(key) === run) this.#inflight.delete(key);
		}
	}

	async #load(
		p: PresentedFile,
		o: { text: boolean; bundle: boolean; force: boolean }
	): Promise<void> {
		const key = p.path;
		const known = this.live[key];
		try {
			const { entry } = await statWorkspaceFile(this.#deviceId, this.#workspaceId, p.path);
			// A link that stays in the workspace reads like the file it points at.
			const link = entry.type === "symlink" && entry.symlink && !entry.symlink.escapes;
			if (entry.type !== "file" && !(link && !entry.symlink?.dangling)) {
				this.live[key] = { state: entry.symlink?.dangling ? "gone" : "error" };
				return;
			}
			// A link has no revision to compare: it is read again on a forced refresh.
			const unchanged =
				entry.revision !== undefined &&
				known?.revision === entry.revision &&
				known?.text !== undefined;
			let text = unchanged ? known?.text : undefined;
			let previewHtml = unchanged ? known?.previewHtml : undefined;
			let notLoaded = unchanged ? known?.notLoaded : undefined;
			if (o.text && text === undefined) {
				if (entry.type === "file" && entry.size > PRESENTED_TEXT_MAX) {
					this.live[key] = { state: "error", revision: entry.revision };
					return;
				}
				const cached = this.#raw.get(key);
				let raw = cached && cached.revision === entry.revision ? cached.text : undefined;
				if (raw === undefined) {
					raw = await this.#readAll(p.path);
					if (entry.revision !== undefined)
						this.#raw.set(key, { revision: entry.revision, text: raw });
				}
				text = raw;
				previewHtml = undefined;
				notLoaded = undefined;
				// The source is in: show it (its preview, for a page, waits for the bundle below).
				this.live[key] = { state: "ok", revision: entry.revision, text };
			}
			const isPage =
				text !== undefined && (p.kind === "html" || (p.kind === "slides" && isHtmlDeck(text)));
			// A page is bundled anew when asked for (the panel opened): the files it names
			// can change without the page's own revision doing so.
			if (isPage && o.bundle && (o.force || previewHtml === undefined)) {
				// What is fetched ahead, and its limit, belong to this call alone; the signal ends
				// every download of it when the bundle is done or its time is up.
				const warm = new Map<string, Promise<Uint8Array>>();
				const run = limiter(FETCH_CONCURRENCY);
				const abort = new AbortController();
				const timer = setTimeout(() => abort.abort(), PAGE_BUNDLE_MS);
				try {
					const bundle = await bundlePage(
						text as string,
						p.path,
						this.#pageReader(warm, abort.signal),
						{
							deck: p.kind === "slides",
							prefetch: (paths) => this.#warmUp(paths, warm, run, abort.signal),
						}
					);
					previewHtml = bundle.html;
					notLoaded = bundle.notLoaded;
				} catch {
					// Not bundling is no reason to lose the page: it previews as it is.
					previewHtml = text;
					notLoaded = undefined;
				} finally {
					clearTimeout(timer);
					abort.abort();
				}
			}
			this.live[key] = { state: "ok", revision: entry.revision, text, previewHtml, notLoaded };
			this.#seen.set(key, p.revision);
		} catch (err) {
			this.#seen.set(key, p.revision);
			// "gone" only when the computer says there is no such file; anything
			// else (offline, not allowed, a timeout) is "couldn't read it".
			this.live[key] = {
				state: err instanceof CodeApiError && err.status === 404 ? "gone" : "error",
			};
		}
	}

	async #readAll(path: string): Promise<string> {
		let out = "";
		let offset = 0;
		for (;;) {
			const chunk = await readWorkspaceFile(this.#deviceId, this.#workspaceId, path, offset);
			if (chunk.encoding !== "utf-8") throw new CodeApiError("not text", 415);
			out += chunk.content ?? "";
			if (chunk.eof || chunk.length <= 0) return out;
			offset += chunk.length;
			if (offset > PRESENTED_TEXT_MAX) throw new CodeApiError("too large", 413);
		}
	}

	/**
	 * Begin fetching the files a page names, four at a time, so the bundler's reads (which stay in
	 * document order, and so assign the page's budgets in that order) mostly find them done. What
	 * is fetched ahead stays within the page's total bound.
	 */
	#warmUp(
		paths: string[],
		warm: Map<string, Promise<Uint8Array>>,
		run: ReturnType<typeof limiter>,
		signal: AbortSignal
	): void {
		let reserved = 0;
		const reserve = (n: number) => {
			if (reserved + n > PAGE_MAX_BYTES) return false;
			reserved += n;
			return true;
		};
		for (const path of paths) {
			const fetched = run(() => this.#asset(path, PAGE_MAX_BYTES, signal, reserve));
			fetched.catch(() => {}); // the read that asks for it sees the failure
			warm.set(path, fetched);
		}
	}

	/**
	 * One file a page names (ADR 0150 item 2), for the bundler: a file, or a link that stays in
	 * the workspace, no bigger than the room the page has left. The computer's own policy and
	 * deny list answer for what it refuses (the read throws, and the page says it did not load).
	 */
	#pageReader(warm: Map<string, Promise<Uint8Array>>, signal: AbortSignal): PageFileReader {
		return async (path, remaining) => {
			const ahead = warm.get(path);
			let bytes: Uint8Array | undefined;
			if (ahead) {
				try {
					bytes = await ahead;
				} catch {
					// Not fetched ahead (over what was reserved, or failed): ask again with the room left.
				}
			}
			bytes ??= await this.#asset(path, remaining, signal);
			if (bytes.length > remaining) throw new PageFileTooLarge();
			return bytes;
		};
	}

	/**
	 * A page's file: from the kept copy when its revision is unchanged, else downloaded with the
	 * cap applied to the bytes as they arrive (a link or a stat that lies cannot get past it).
	 * The stat is what names the revision and refuses a folder before anything is downloaded.
	 */
	async #asset(
		path: string,
		cap: number,
		signal: AbortSignal,
		reserve?: (n: number) => boolean
	): Promise<Uint8Array> {
		const { entry } = await statWorkspaceFile(this.#deviceId, this.#workspaceId, path);
		const link = entry.type === "symlink" && entry.symlink && !entry.symlink.escapes;
		if (entry.type !== "file" && !(link && !entry.symlink?.dangling)) {
			throw new CodeApiError("not a file", 404);
		}
		// A link's size is not known before it is read, so its bytes cannot be reserved: it is
		// left to the in-order read, which has the room that is really left.
		if (entry.type === "symlink" && reserve) throw new PageFileTooLarge();
		if (entry.type === "file" && (entry.size > cap || (reserve && !reserve(entry.size)))) {
			throw new PageFileTooLarge();
		}
		const kept = this.#assets.get(path);
		if (kept && entry.revision !== undefined && kept.revision === entry.revision) {
			if (kept.bytes.length > cap) throw new PageFileTooLarge();
			// most recently used last
			this.#assets.delete(path);
			this.#assets.set(path, kept);
			return kept.bytes;
		}
		let bytes: Uint8Array;
		try {
			bytes = new Uint8Array(await fetchWithinCap(this.#downloadUrl(path), cap, signal));
		} catch (err) {
			if (err instanceof OverCapError) throw new PageFileTooLarge();
			throw err;
		}
		if (entry.revision !== undefined) this.#keep(path, entry.revision, bytes);
		return bytes;
	}

	#keep(path: string, revision: string, bytes: Uint8Array) {
		const old = this.#assets.get(path);
		if (old) {
			this.#assetBytes -= old.bytes.length;
			this.#assets.delete(path);
		}
		if (bytes.length > ASSET_CACHE_ENTRY_BYTES) return;
		this.#assets.set(path, { revision, bytes });
		this.#assetBytes += bytes.length;
		for (const [k, v] of this.#assets) {
			if (this.#assetBytes <= ASSET_CACHE_BYTES) break;
			this.#assets.delete(k);
			this.#assetBytes -= v.bytes.length;
		}
	}

	#downloadUrl(path: string): string {
		return workspaceFileDownloadUrl(this.#deviceId, this.#workspaceId, path);
	}

	/** The file's bytes, for Download and an inline image: `files.download` through the chat. */
	async bytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
		const res = await fetch(this.#downloadUrl(path));
		if (!res.ok) throw new CodeApiError(await res.text(), res.status);
		return new Uint8Array(await res.arrayBuffer());
	}
}
