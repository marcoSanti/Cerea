import {
	CodeApiError,
	readWorkspaceFile,
	statWorkspaceFile,
	workspaceFileDownloadUrl,
} from "#lib/codeApi.ts";
import { isHtmlDeck } from "#lib/utils/artifacts.ts";
import { bundlePage, PageFileTooLarge, type PageFileReader } from "#lib/utils/pageBundle.ts";
import type { PresentedLive } from "#lib/utils/presentedArtifacts.ts";
import {
	artifactKindOfPresented,
	PRESENTED_TEXT_MAX,
	type PresentedFile,
} from "#lib/utils/presentedFile.ts";

/** Distinct shown paths whose text is read ahead; the rest are read when opened. */
const READ_AHEAD = 8;
/** Pages cost a read per file they name, so fewer of them are bundled ahead. */
const PAGE_READ_AHEAD = 2;

const isPage = (p: Pick<PresentedFile, "kind">) => p.kind === "html" || p.kind === "slides";

/**
 * The computer's current word on the files an agent showed in one session:
 * each one's state (still there, gone, unreadable), its current revision and,
 * for a page or document, its current text. Everything is read from the
 * computer by `files.stat` / `files.read` when the transcript shows the card
 * (or the panel opens), never kept by the chat: the file's bytes are not part
 * of the transcript, only its name.
 */
export class PresentedFilesStore {
	live = $state<Record<string, PresentedLive | undefined>>({});
	#deviceId: string;
	#workspaceId: string;
	#seen = new Map<string, string>(); // path -> revision last looked up for
	#inflight = new Set<string>();
	/** A page's own text as read, so bundling it again reads only the files it names. */
	#raw = new Map<string, { revision: string; text: string }>();

	constructor(deviceId: string, workspaceId: string) {
		this.#deviceId = deviceId;
		this.#workspaceId = workspaceId;
	}

	/** Look up what a transcript names: one stat per distinct path, text for the most recent. */
	async sync(shown: PresentedFile[]): Promise<void> {
		const latest = new Map<string, PresentedFile>();
		for (const p of shown) latest.set(p.path, p);
		const paths = [...latest.values()];
		const readable = paths.filter(
			(p) => artifactKindOfPresented(p.kind) && p.size <= PRESENTED_TEXT_MAX
		);
		const ahead = new Set(
			[
				...readable.filter((p) => !isPage(p)).slice(-READ_AHEAD),
				...readable.filter(isPage).slice(-PAGE_READ_AHEAD),
			].map((p) => p.path)
		);
		await Promise.all(paths.map((p) => this.#lookup(p, ahead.has(p.path), false)));
	}

	/** Look the file up again (the panel opened): a changed file is read anew. */
	async refresh(p: PresentedFile): Promise<void> {
		await this.#lookup(p, artifactKindOfPresented(p.kind) !== undefined, true);
	}

	async #lookup(p: PresentedFile, withText: boolean, force: boolean): Promise<void> {
		const key = p.path;
		const known = this.live[key];
		const wantsText = withText && known?.state === "ok" && known.text === undefined;
		// Seen this revision of the shown call and needing nothing more: nothing to ask.
		if (!force && known && !wantsText && this.#seen.get(key) === p.revision) return;
		if (this.#inflight.has(key)) return;
		this.#inflight.add(key);
		try {
			const { entry } = await statWorkspaceFile(this.#deviceId, this.#workspaceId, p.path);
			// A link that stays in the workspace reads like the file it points at.
			const link = entry.type === "symlink" && entry.symlink && !entry.symlink.escapes;
			if (entry.type !== "file" && !(link && !entry.symlink?.dangling)) {
				this.live[key] = { state: entry.symlink?.dangling ? "gone" : "error" };
				return;
			}
			// A page is bundled anew when asked for (the panel opened): the files it names
			// can change without the page's own revision doing so.
			const unchanged =
				known?.revision === entry.revision && known?.text !== undefined && !(force && isPage(p));
			let text = unchanged ? known?.text : undefined;
			let notLoaded = unchanged ? known?.notLoaded : undefined;
			if (withText && text === undefined) {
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
				if (p.kind === "html" || (p.kind === "slides" && isHtmlDeck(text))) {
					const bundle = await bundlePage(text, p.path, this.#readPageFile, {
						deck: p.kind === "slides",
					});
					text = bundle.html;
					notLoaded = bundle.notLoaded;
				}
			}
			this.live[key] = { state: "ok", revision: entry.revision, text, notLoaded };
			this.#seen.set(key, p.revision);
		} catch (err) {
			this.#seen.set(key, p.revision);
			// "gone" only when the computer says there is no such file; anything
			// else (offline, not allowed, a timeout) is "couldn't read it".
			this.live[key] = {
				state: err instanceof CodeApiError && err.status === 404 ? "gone" : "error",
			};
		} finally {
			this.#inflight.delete(key);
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
	 * One file a page names (ADR 0150 item 2), for the bundler: a file, or a link that stays in
	 * the workspace, no bigger than the room the page has left. The computer's own policy and
	 * deny list answer for what it refuses (the read throws, and the page says it did not load).
	 */
	#readPageFile: PageFileReader = async (path, remaining) => {
		const { entry } = await statWorkspaceFile(this.#deviceId, this.#workspaceId, path);
		const link = entry.type === "symlink" && entry.symlink && !entry.symlink.escapes;
		if (entry.type !== "file" && !(link && !entry.symlink?.dangling)) {
			throw new CodeApiError("not a file", 404);
		}
		if (entry.type === "file" && entry.size > remaining) throw new PageFileTooLarge();
		return this.bytes(path);
	};

	/** The file's bytes, for Download and an inline image: `files.download` through the chat. */
	async bytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
		const res = await fetch(workspaceFileDownloadUrl(this.#deviceId, this.#workspaceId, path));
		if (!res.ok) throw new CodeApiError(await res.text(), res.status);
		return new Uint8Array(await res.arrayBuffer());
	}
}
