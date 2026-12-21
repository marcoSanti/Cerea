import { afterEach, describe, expect, it, vi } from "vitest";

const stat = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());

vi.mock("#lib/codeApi.ts", () => {
	class CodeApiError extends Error {
		constructor(
			message: string,
			readonly status: number
		) {
			super(message);
		}
	}
	return {
		CodeApiError,
		statWorkspaceFile: stat,
		readWorkspaceFile: read,
		workspaceFileDownloadUrl: (_d: string, _w: string, path: string) => `http://dl.test/${path}`,
	};
});

import { PresentedFilesStore } from "./presentedFiles.svelte";
import type { PresentedFile } from "./presentedFile";

const page: PresentedFile = {
	callId: "c",
	path: "index.html",
	kind: "html",
	size: 10,
	revision: "r1",
};

type Entry = { type: string; size: number; revision?: string; symlink?: object };
function setup(entries: Record<string, Entry>, files: Record<string, string>, html: string) {
	const downloads: string[] = [];
	const signals: (AbortSignal | undefined)[] = [];
	stat.mockImplementation(async (_d: string, _w: string, path: string) => {
		const entry = entries[path] ?? { type: "file", size: 1, revision: "x" };
		return { entry };
	});
	read.mockImplementation(async () => ({
		encoding: "utf-8",
		content: html,
		eof: true,
		length: html.length,
	}));
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			const path = url.replace("http://dl.test/", "");
			downloads.push(path);
			signals.push(init?.signal ?? undefined);
			return new Response(files[path] ?? "");
		})
	);
	return { downloads, signals };
}

afterEach(() => {
	vi.unstubAllGlobals();
	stat.mockReset();
	read.mockReset();
});

describe("PresentedFilesStore", () => {
	it("leaves a link to the in-order read instead of fetching it ahead", async () => {
		const { downloads } = setup(
			{
				"index.html": { type: "file", size: 10, revision: "r1" },
				"a.js": { type: "file", size: 3, revision: "ra" },
				"link.js": { type: "symlink", size: 0, symlink: { escapes: false, dangling: false } },
			},
			{ "a.js": "A();", "link.js": "L();" },
			`<script src="link.js"></script><script src="a.js"></script>`
		);
		const store = new PresentedFilesStore("d", "w");
		await store.refresh(page);
		// The link is still read, once, by the bundler's own ask, and its text is inlined.
		expect(downloads.filter((p) => p === "link.js")).toHaveLength(1);
		expect(store.live["index.html"]?.previewHtml).toContain("L();");
		expect(store.live["index.html"]?.previewHtml).toContain("A();");
	});

	it("aborts the page's downloads when the bundle is done", async () => {
		const { signals } = setup(
			{ "index.html": { type: "file", size: 10, revision: "r1" } },
			{ "a.js": "A();" },
			`<script src="a.js"></script>`
		);
		const store = new PresentedFilesStore("d", "w");
		await store.refresh(page);
		expect(signals.length).toBeGreaterThan(0);
		expect(signals.every((s) => s?.aborted === true)).toBe(true);
	});

	it("reads a shown link again on a forced refresh, since it has no revision", async () => {
		setup(
			{ "index.html": { type: "symlink", size: 0, symlink: { escapes: false, dangling: false } } },
			{},
			"<p>one</p>"
		);
		const store = new PresentedFilesStore("d", "w");
		await store.refresh(page);
		expect(read).toHaveBeenCalledTimes(1);
		read.mockImplementation(async () => ({
			encoding: "utf-8",
			content: "<p>two</p>",
			eof: true,
			length: 10,
		}));
		await store.refresh(page);
		expect(read).toHaveBeenCalledTimes(2);
		expect(store.live["index.html"]?.text).toBe("<p>two</p>");
	});

	function cerea(artifacts: unknown[] = [], prune?: unknown, postStatus = 200) {
		const posts: Record<string, unknown>[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				if (init?.method === "POST" && url.endsWith("/prune")) return Response.json(prune);
				if (init?.method === "POST") {
					posts.push(JSON.parse(String(init.body)));
					await new Promise((r) => setTimeout(r, 5));
					if (postStatus !== 200) return new Response("no", { status: postStatus });
					return Response.json({ copied: false, reason: "unavailable" });
				}
				return Response.json({ machine: "Box", artifacts });
			})
		);
		return { posts };
	}
	const version = (sha: string, over: Record<string, unknown> = {}) => ({
		sha256: sha,
		size: 1,
		mime: "text/html",
		author: "agent" as const,
		at: "2026-12-20T10:00:00Z",
		changedSinceShown: false,
		...over,
	});

	it("keeps exactly the versions the server kept after 'delete older versions'", async () => {
		const [a, b, c] = ["a", "b", "c"].map((x) => x.repeat(64));
		cerea([], { deleted: 1, keptShared: 1, kept: [a, c] });
		const store = new PresentedFilesStore("d", "w", "s");
		store.copies["index.html"] = {
			id: "f1",
			path: "index.html",
			versions: [version(a), version(b), version(c)],
		};
		expect(await store.deleteOlder("index.html")).toEqual({ deleted: 1, keptShared: 1 });
		expect(store.copies["index.html"]?.versions.map((v) => v.sha256)).toEqual([a, c]);
	});

	it("copies once per show, not once per path: two shows of a file are two copies, one show is one", async () => {
		const { posts } = cerea();
		stat.mockResolvedValue({ entry: { type: "file", size: 1, revision: "x" } });
		const store = new PresentedFilesStore("d", "w", "s");
		const second = { ...page, callId: "c2", revision: "r2" };
		await Promise.all([
			store.openCopy(page),
			store.openCopy(page),
			store.openCopy(second),
			store.openCopy(second),
		]);
		expect(posts.map((p) => p.callId).sort()).toEqual(["c", "c2"]);
	});

	it("does not ask again for a show the server refused (404), but does for another show", async () => {
		const { posts } = cerea([], undefined, 404);
		stat.mockResolvedValue({ entry: { type: "file", size: 1, revision: "x" } });
		const store = new PresentedFilesStore("d", "w", "s");
		await store.openCopy(page);
		await store.openCopy(page);
		await store.openCopy({ ...page, callId: "c2" });
		expect(posts.map((p) => p.callId)).toEqual(["c", "c2"]);
	});

	it("asks again after a failure that may pass (a 502)", async () => {
		const { posts } = cerea([], undefined, 502);
		stat.mockResolvedValue({ entry: { type: "file", size: 1, revision: "x" } });
		const store = new PresentedFilesStore("d", "w", "s");
		await store.openCopy(page);
		await store.openCopy(page);
		expect(posts).toHaveLength(2);
	});

	it("takes a copy that stands for this show (the same bytes shown again) as the show's own", async () => {
		const { posts } = cerea([
			{
				id: "f1",
				path: "index.html",
				versions: [version("a".repeat(64), { callId: "c0", callIds: ["c0", "c"] })],
			},
		]);
		const store = new PresentedFilesStore("d", "w", "s");
		await store.openCopy(page);
		expect(posts).toEqual([]);
	});
});
