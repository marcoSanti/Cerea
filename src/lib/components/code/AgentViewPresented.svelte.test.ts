import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { page as browserPage } from "vitest/browser";
import { renderWithApp, unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import AgentView from "./AgentView.svelte";
import { sidePane } from "#lib/stores/sidePane.svelte.ts";
import { codeDeviceList } from "#lib/stores/codeDeviceList.svelte.ts";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { ToolResultStatus } from "#lib/types/Tool.ts";
import type { AgentStreamUpdate } from "#lib/types/CodeAgent.ts";
import { CodeApiError } from "#lib/codeApi.ts";
import { clearTranscripts } from "#lib/stores/agentTranscriptCache.ts";

/**
 * An agent shows the user a file (`show_user`): the transcript carries a card
 * made by the chat's own ArtifactCard / FileArtifactCard, and a click opens the
 * chat's own ArtifactPanel beside it. The machine is a fake: a stream the test
 * opens with frames, and a files API answering stat / read / download.
 */
const fake = vi.hoisted(() => ({
	frames: [] as unknown[],
	release: null as null | (() => void),
	/** path -> what the computer holds now (absent: no such file). */
	files: {} as Record<string, { revision: string; text?: string; size?: number } | undefined>,
	stats: [] as string[],
	reads: [] as string[],
	/** Frames the mocked stream yields after its history (the live tail). */
	live: [] as unknown[],
	wake: null as null | (() => void),
}));

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));

vi.mock("#lib/codeAgentStream.ts", () => ({
	agentStreamUrl: () => "",
	async *codeAgentStream(_device: string, _agent: string, signal: AbortSignal) {
		await new Promise<void>((resolve) => {
			fake.release = resolve;
			signal.addEventListener("abort", () => resolve());
		});
		for (const frame of fake.frames) yield frame as AgentStreamUpdate;
		yield { type: "historyDone" } as AgentStreamUpdate;
		while (!signal.aborted) {
			while (fake.live.length > 0) yield fake.live.shift() as AgentStreamUpdate;
			await new Promise<void>((resolve) => {
				fake.wake = resolve;
				signal.addEventListener("abort", () => resolve());
			});
		}
	},
}));

vi.mock("#lib/codeApi.ts", async (importOriginal) => {
	const original = await importOriginal<typeof import("#lib/codeApi.ts")>();
	return {
		...original,
		getAgent: async () => ({
			agent: {
				id: "a1",
				workspaceId: "w1",
				title: "Build it",
				provider: "opencode",
				state: "idle",
				updatedAt: "2026-12-04T00:00:00Z",
				modeId: null,
				modelId: null,
				permissionMode: "ask",
				parentId: null,
			},
			cwd: "/w",
			enrollmentExpired: false,
		}),
		statWorkspaceFile: async (_d: string, _w: string, path: string) => {
			fake.stats.push(path);
			const f = fake.files[path];
			if (!f) throw new original.CodeApiError("no such path", 404);
			return {
				entry: {
					name: path,
					path,
					type: "file",
					size: f.size ?? f.text?.length ?? 0,
					mtime: "",
					revision: f.revision,
					hidden: false,
					ignored: false,
					redacted: false,
				},
			};
		},
		readWorkspaceFile: async (_d: string, _w: string, path: string) => {
			fake.reads.push(path);
			const f = fake.files[path];
			if (!f) throw new original.CodeApiError("no such path", 404);
			return {
				path,
				revision: f.revision,
				size: f.text?.length ?? 0,
				offset: 0,
				length: f.text?.length ?? 0,
				eof: true,
				kind: "text",
				mime: "text/html",
				encoding: "utf-8",
				content: f.text ?? "",
			};
		},
		workspaceFileDownloadUrl: (_d: string, _w: string, path: string) => `/dl/${path}`,
		listWorkspaces: async () => ({ workspaces: [] }),
		listSubagents: async () => ({ subagents: [] }),
		listProviderModes: async () => ({ modes: [] }),
		listProviderModels: async () => ({ models: [] }),
		getPermissionRules: async () => ({
			mode: "ask",
			rules: [],
			savedApprovals: [],
			ceiling: {},
		}),
	};
});

const PAGE = "<!doctype html><html><body><h1>Quarterly numbers</h1></body></html>";

function presentedFrames(
	over: Partial<{
		path: string;
		kind: string;
		view: string;
		title: string;
		note: string;
		revision: string;
		size: number;
		callId: string;
	}> = {}
): AgentStreamUpdate[] {
	const p = {
		path: "out/report.html",
		kind: "html",
		title: "Quarterly report",
		revision: "r1",
		size: PAGE.length,
		callId: "call_1",
		...over,
	};
	const call = { name: "show_user", parameters: { path: p.path } };
	return [
		{ type: "messageBoundary", role: "user", messageId: "u1" },
		{ type: "user", text: "make me a report" },
		{ type: "messageBoundary", role: "assistant", messageId: "a1" },
		{
			type: MessageUpdateType.Tool,
			subtype: MessageToolUpdateType.Call,
			uuid: p.callId,
			call,
		},
		{
			type: MessageUpdateType.Tool,
			subtype: MessageToolUpdateType.Result,
			uuid: p.callId,
			result: {
				status: ToolResultStatus.Success,
				call,
				outputs: [
					{ text: `Shown to you: ${p.title} (${p.path})` },
					{
						presented: {
							path: p.path,
							kind: p.kind,
							...(p.view ? { view: p.view } : {}),
							title: p.title,
							note: p.note,
							size: p.size,
							revision: p.revision,
						},
					},
				],
				display: true,
			},
		},
		{ type: MessageUpdateType.Stream, token: "Done, have a look.", partId: "p1" },
		{ type: MessageUpdateType.TurnState, state: "done", serverNow: 0 },
	] as unknown as AgentStreamUpdate[];
}

function mount(showUser = true) {
	codeDeviceList.devices = [
		{
			id: "d1",
			name: "Box",
			status: "paired",
			online: true,
			backends: [{ id: "opencode", capabilities: { showUser } }],
			machine: { capabilities: { files: true, fileDownload: true } },
			policy: {},
		},
	] as unknown as typeof codeDeviceList.devices;
	codeDeviceList.loading = false;
	return renderWithApp(
		AgentView,
		{ deviceId: "d1", agentId: "a1", workspaceId: "w1" },
		{ page: { data: { codeFilesEnabled: true } } }
	);
}

/** Dispatched on the element: this harness renders the view without the page's own
 * `pointer-events-auto` shell, so a pointer-driven click lands on a `pointer-events-none` root. */
async function press(locator: Parameters<typeof expect.element>[0] & { element(): Element }) {
	await expect.element(locator).toBeVisible();
	(locator.element() as HTMLElement).click();
}

async function arrive(frames: unknown[]) {
	await vi.waitFor(() => expect(fake.release).not.toBeNull());
	fake.frames = frames;
	fake.release?.();
}

beforeEach(async () => {
	fake.frames = [];
	fake.release = null;
	fake.files = { "out/report.html": { revision: "r1", text: PAGE } };
	fake.stats = [];
	fake.reads = [];
	fake.live = [];
	fake.wake = null;
	clearTranscripts();
	sidePane.reset();
	await browserPage.viewport(1280, 800);
});

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	sidePane.reset();
});

describe("an agent shows the user a page", () => {
	it("renders the chat's own artifact card in the transcript", async () => {
		const screen = await mount();
		await arrive(presentedFrames({ note: "Charts are on the second tab." }));
		const card = screen.getByRole("button", { name: "Open file: Quarterly report" });
		await expect.element(card).toBeVisible();
		await expect
			.element(screen.getByTestId("agent-presented"))
			.toHaveAttribute("data-kind", "html");
		// the kind line of the chat's card, then the agent's note
		await expect.element(card).toMatchTextContent("Web app");
		await expect
			.element(screen.getByTestId("agent-presented-note"))
			.toMatchTextContent("Charts are on the second tab.");
		// the plain tool row gave way to the card, and the answer after it still reads
		await expect.element(screen.getByText("Done, have a look.")).toBeVisible();
		await expect.element(screen.getByText("Shown to you:")).not.toBeInTheDocument();
	});

	it("opens the chat's panel beside the transcript, in a sandbox with no network and no origin", async () => {
		const screen = await mount();
		await arrive(presentedFrames());
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		await vi.waitFor(() => expect(sidePane.open).toBe(true));
		expect(sidePane.view).toBe("artifact");
		const frame = await vi.waitUntil(() =>
			document.querySelector<HTMLIFrameElement>('iframe[title="File preview"], aside iframe')
		);
		const sandbox = frame.getAttribute("sandbox") ?? "";
		expect(sandbox).not.toContain("allow-same-origin");
		expect(sandbox).not.toContain("allow-top-navigation");
		await vi.waitFor(() =>
			expect(frame.getAttribute("srcdoc") ?? "").toContain("Quarterly numbers")
		);
		// the srcdoc forbids network (the same CSP the chat's preview carries)
		expect(frame.getAttribute("srcdoc")).toMatch(/connect-src 'none'|default-src 'none'/);
		expect(fake.reads).toEqual(["out/report.html"]);
	});

	it("gets its card when the call arrives live, after the history", async () => {
		const screen = await mount();
		await arrive([]);
		await expect.element(screen.getByText("Ready when you are")).toBeVisible();
		fake.live.push(...presentedFrames().slice(3, 5));
		fake.wake?.();
		await expect
			.element(screen.getByRole("button", { name: "Open file: Quarterly report" }))
			.toBeVisible();
	});

	it("is still there after a reload: the transcript is the computer's, the card is derived from it", async () => {
		const first = await mount();
		await arrive(presentedFrames());
		await expect
			.element(first.getByRole("button", { name: "Open file: Quarterly report" }))
			.toBeVisible();
		await unmountRendered();
		fake.release = null;
		clearTranscripts();
		const second = await mount();
		await arrive(presentedFrames());
		await expect
			.element(second.getByRole("button", { name: "Open file: Quarterly report" }))
			.toBeVisible();
	});

	it("shows nothing new for a galopin without the showUser capability, and breaks nothing", async () => {
		const screen = await mount(false);
		await arrive(presentedFrames());
		await expect.element(screen.getByText("Done, have a look.")).toBeVisible();
		expect(screen.getByTestId("agent-presented").elements()).toHaveLength(0);
		expect(fake.stats).toEqual([]);
	});

	it("says when the file is no longer on the computer, and cannot be opened", async () => {
		fake.files = {};
		const screen = await mount();
		await arrive(presentedFrames());
		const card = screen.getByRole("button", { name: "Open file: Quarterly report" });
		await expect.element(card).toMatchTextContent("No longer on the computer");
		await expect.element(card).toBeDisabled();
	});

	it("says when the file changed since it was shown, and the panel shows the current one", async () => {
		fake.files = {
			"out/report.html": { revision: "r2", text: PAGE.replace("Quarterly", "Annual") },
		};
		const screen = await mount();
		await arrive(presentedFrames({ revision: "r1" }));
		const card = screen.getByRole("button", { name: "Open file: Quarterly report" });
		await expect.element(card).toMatchTextContent("changed since shown");
		await press(card);
		await expect.element(screen.getByTestId("presented-changed")).toBeVisible();
		const frame = await vi.waitUntil(() =>
			document.querySelector<HTMLIFrameElement>("aside iframe")
		);
		await vi.waitFor(() => expect(frame.getAttribute("srcdoc") ?? "").toContain("Annual numbers"));
	});

	it("says which files a page refers to were not loaded", async () => {
		const withCss =
			'<html><head><link rel="stylesheet" href="style.css"></head><body><img src="https://x.example/a.png"><img src="../up.png">x</body></html>';
		fake.files = { "out/report.html": { revision: "r1", text: withCss } };
		const screen = await mount();
		await arrive(presentedFrames());
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		await expect
			.element(screen.getByTestId("presented-not-loaded"))
			.toMatchTextContent(
				"This page refers to files that were not loaded: out/style.css, https://x.example/a.png, ../up.png."
			);
	});

	it("loads the files a page names, from its folder, into the page it frames", async () => {
		const page =
			'<html><head><link rel="stylesheet" href="style.css"></head><body><h1>Styled</h1></body></html>';
		fake.files = {
			"out/report.html": { revision: "r1", text: page },
			"out/style.css": { revision: "c1", text: "h1{color:red}" },
		};
		vi.stubGlobal("fetch", async (url: string) => {
			const path = String(url).replace("/dl/", "");
			const f = fake.files[path];
			return f ? new Response(f.text ?? "", { status: 200 }) : new Response("no", { status: 404 });
		});
		const screen = await mount();
		await arrive(presentedFrames());
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		const frame = screen.getByTitle("File preview").element() as HTMLIFrameElement;
		await vi.waitFor(() => expect(frame.getAttribute("srcdoc") ?? "").toContain("h1{color:red}"));
		expect(frame.getAttribute("srcdoc")).not.toContain("style.css");
		expect(screen.getByTestId("presented-not-loaded").elements()).toHaveLength(0);
	});

	it("keeps the page's source as it is for the Code tab, and downloads unchanged files once", async () => {
		const page =
			'<html><head><link rel="stylesheet" href="style.css"></head><body><h1>Styled</h1></body></html>';
		fake.files = {
			"out/report.html": { revision: "r1", text: page },
			"out/style.css": { revision: "c1", text: "h1{color:red}" },
		};
		const downloads: string[] = [];
		vi.stubGlobal("fetch", async (url: string) => {
			if (String(url).startsWith("/dl/")) downloads.push(String(url));
			const f = fake.files[String(url).replace("/dl/", "")];
			return f ? new Response(f.text ?? "", { status: 200 }) : new Response("no", { status: 404 });
		});
		const screen = await mount();
		await arrive(presentedFrames());
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		const frame = screen.getByTitle("File preview").element() as HTMLIFrameElement;
		await vi.waitFor(() => expect(frame.getAttribute("srcdoc") ?? "").toContain("h1{color:red}"));
		expect(downloads).toEqual(["/dl/out/style.css"]);
		// the Code tab is the file the agent wrote, not the bundle
		await press(screen.getByRole("button", { name: "Code", exact: true }));
		await expect.element(screen.getByText("Styled")).toBeVisible();
		expect(document.body.textContent).toContain('href="style.css"');
		expect(document.body.textContent).not.toContain("h1{color:red}");
		// opening it again bundles again, from the copy kept for the unchanged revision
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		await press(screen.getByRole("button", { name: "Preview", exact: true }));
		await vi.waitFor(() => expect(fake.stats.filter((x) => x === "out/style.css").length).toBe(2));
		expect(downloads).toEqual(["/dl/out/style.css"]);
	});

	it("does not bundle a file bigger than its download turns out to be allowed", async () => {
		const page = '<html><body><img src="big.png"></body></html>';
		fake.files = {
			"out/report.html": { revision: "r1", text: page },
			// the stat says it is small; the download is not
			"out/big.png": { revision: "b1", text: "x", size: 10 },
		};
		vi.stubGlobal("fetch", async () => {
			const body = new Uint8Array(17 << 20);
			return new Response(body, { status: 200 });
		});
		const screen = await mount();
		await arrive(presentedFrames());
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		await expect
			.element(screen.getByTestId("presented-not-loaded"))
			.toMatchTextContent("out/big.png");
	});

	it("shows no such notice for a self-contained page", async () => {
		const screen = await mount();
		await arrive(presentedFrames());
		await press(screen.getByRole("button", { name: "Open file: Quarterly report" }));
		await vi.waitFor(() => expect(sidePane.open).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(screen.getByTestId("presented-not-loaded").elements()).toHaveLength(0);
	});
});

describe("an agent shows the user other kinds of file", () => {
	it("opens a markdown report and a table in the same panel", async () => {
		fake.files = { "r.md": { revision: "m1", text: "# Findings\n\nAll good." } };
		const screen = await mount();
		await arrive(
			presentedFrames({ path: "r.md", kind: "markdown", title: "Findings", revision: "m1" })
		);
		await press(screen.getByRole("button", { name: "Open file: Findings" }));
		await expect.element(screen.getByText("All good.")).toBeVisible();
	});

	it("opens a source file as code", async () => {
		fake.files = { "tool.py": { revision: "c1", text: 'print("hello from the agent")' } };
		const screen = await mount();
		await arrive(
			presentedFrames({
				path: "tool.py",
				kind: "file",
				view: "code",
				title: "Tool",
				revision: "c1",
			})
		);
		await press(screen.getByRole("button", { name: "Open file: Tool" }));
		await expect.element(screen.getByText("hello from the agent")).toBeVisible();
		// the chat's Run button runs Python in the browser: not what an agent's file is for
		expect(screen.getByRole("button", { name: "Run code" }).elements()).toHaveLength(0);
	});

	it("opens a source file an older galopin recorded as a plain file, as code with no Run button", async () => {
		fake.files = { "old.py": { revision: "c2", text: 'print("from an older galopin")' } };
		const screen = await mount();
		await arrive(presentedFrames({ path: "old.py", kind: "file", title: "Old", revision: "c2" }));
		await press(screen.getByRole("button", { name: "Open file: Old" }));
		await expect.element(screen.getByText("from an older galopin")).toBeVisible();
		expect(screen.getByRole("button", { name: "Run code" }).elements()).toHaveLength(0);
	});

	it("opens a diagram an older galopin recorded as a plain file, by its extension", async () => {
		fake.files = { "flow.mmd": { revision: "d1", text: "graph TD; A-->B" } };
		const screen = await mount();
		await arrive(
			presentedFrames({ path: "flow.mmd", kind: "file", title: "Flow", revision: "d1" })
		);
		await press(screen.getByRole("button", { name: "Open file: Flow" }));
		const frame = screen.getByTitle("File preview").element() as HTMLIFrameElement;
		await vi.waitFor(() => expect(frame.getAttribute("srcdoc") ?? "").toContain("graph TD"));
	});

	it("shows a file card with Download for a pdf, reading the bytes from the computer", async () => {
		const fetched: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				fetched.push(url);
				return new Response(new Uint8Array([37, 80, 68, 70]));
			})
		);
		fake.files = { "out/doc.pdf": { revision: "p1", size: 4 } };
		const screen = await mount();
		await arrive(
			presentedFrames({ path: "out/doc.pdf", kind: "pdf", title: "Doc", revision: "p1", size: 4 })
		);
		await expect.element(screen.getByTestId("file-artifact-card")).toBeVisible();
		await expect.element(screen.getByTestId("file-artifact-card")).toMatchTextContent("doc.pdf");
		// a pdf has no panel here: Open is not offered, Download is
		await expect.element(screen.getByRole("button", { name: /^Open/ })).not.toBeInTheDocument();
		await press(screen.getByRole("button", { name: "Download doc.pdf" }));
		await vi.waitFor(() => expect(fetched).toContain("/dl/out/doc.pdf"));
	});

	it("says a file card's file is gone", async () => {
		fake.files = {};
		const screen = await mount();
		await arrive(
			presentedFrames({ path: "out/doc.pdf", kind: "pdf", title: "Doc", revision: "p1", size: 4 })
		);
		await expect
			.element(screen.getByTestId("file-unavailable"))
			.toMatchTextContent("This file is no longer on the computer.");
		await expect
			.element(screen.getByRole("button", { name: "Download doc.pdf" }))
			.not.toBeInTheDocument();
	});

	it("shows a raster image inline under its card", async () => {
		const png = Uint8Array.from(
			atob(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
			),
			(c) => c.charCodeAt(0)
		);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(png))
		);
		fake.files = { "out/c.png": { revision: "i1", size: png.length } };
		const screen = await mount();
		await arrive(
			presentedFrames({
				path: "out/c.png",
				kind: "image",
				title: "Chart",
				revision: "i1",
				size: png.length,
			})
		);
		await expect.element(screen.getByRole("img", { name: /c\.png/ })).toBeVisible();
	});

	it("takes nothing a machine claims on trust: a path outside the workspace shows no card", async () => {
		const screen = await mount();
		await arrive(presentedFrames({ path: "../secrets.html" }));
		await expect.element(screen.getByText("Done, have a look.")).toBeVisible();
		expect(screen.getByTestId("agent-presented").elements()).toHaveLength(0);
		expect(CodeApiError).toBeDefined();
	});
});
