/**
 * The model transcript goes into the composer first and is never sent by the
 * recorder; a message with spoken text goes out marked, one that was only typed
 * does not.
 */
import ChatWindow from "./ChatWindow.svelte";
import { renderWithApp } from "../__tests__/renderWithApp";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { writable } from "svelte/store";
import { page as browserPage } from "vitest/browser";
import { CONVERSATIONS_CONTEXT_KEY } from "#lib/stores/conversations.svelte.ts";
import { get } from "svelte/store";
import { error } from "#lib/stores/errors.ts";
import { sidePane } from "#lib/stores/sidePane.svelte.ts";
import {
	FakeSocket,
	FakeWorkletNode,
	completed,
	delta,
	stubLiveGlobals,
} from "#lib/utils/liveDictation.testutil.ts";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));
vi.mock("#lib/stores/mcpServers.ts", async () => {
	const { writable, derived } = await import("svelte/store");
	const { vi } = await import("vitest");
	const allMcpServers = writable([]);
	const selectedServerIds = writable(new Set<string>());
	const enabledServers = derived([allMcpServers, selectedServerIds], ([$a, $s]) =>
		($a as { id: string }[]).filter((s) => ($s as Set<string>).has(s.id))
	);
	return {
		allMcpServers,
		selectedServerIds,
		enabledServers,
		enabledServersCount: derived(enabledServers, ($enabled) => ($enabled as unknown[]).length),
		mcpServersLoaded: writable(true),
		toggleServer: vi.fn(),
		disableAllServers: vi.fn(),
		healthCheckServer: vi.fn(async () => ({ status: "unknown" })),
	};
});
vi.mock("#lib/stores/mcpConnectors.ts", async () => {
	const { writable, derived } = await import("svelte/store");
	const { vi } = await import("vitest");
	const connectors = writable([]);
	const selectedConnectorIds = writable(new Set<string>());
	const enabledConnectors = derived([connectors, selectedConnectorIds], ([$a, $s]) =>
		($a as { id: string }[]).filter((c) => ($s as Set<string>).has(c.id))
	);
	return {
		connectors,
		connectorsLoaded: writable(true),
		connectorsFailed: writable(false),
		selectedConnectorIds,
		enabledConnectors,
		enabledConnectorsCount: derived(enabledConnectors, ($e) => ($e as unknown[]).length),
		totalEnabledMcpCount: derived(enabledConnectors, () => 0),
		refreshConnectors: vi.fn(async () => {}),
		toggleConnector: vi.fn(),
		disableAllConnectors: vi.fn(),
		selectConnector: vi.fn(),
		migrateCustomServers: vi.fn(async () => 0),
		addConnector: vi.fn(async () => ({})),
	};
});

class FakeRecorder {
	static isTypeSupported = () => true;
	state: "inactive" | "recording" = "inactive";
	ondataavailable: ((e: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor(
		public stream: unknown,
		public options: unknown
	) {}
	start() {
		this.state = "recording";
		queueMicrotask(() =>
			this.ondataavailable?.({ data: new Blob([new Uint8Array(64)], { type: "audio/webm" }) })
		);
	}
	stop() {
		this.state = "inactive";
		this.onstop?.();
	}
}
class FakeAudioContext {
	createMediaStreamSource() {
		return { connect() {} };
	}
	createAnalyser() {
		return {
			fftSize: 0,
			smoothingTimeConstant: 0,
			frequencyBinCount: 32,
			getByteFrequencyData() {},
		};
	}
	close() {}
}

let release: (() => void) | null = null;
let hold = false;

beforeEach(() => {
	sidePane.reset();
	hold = false;
	localStorage.clear();
	release = null;
	vi.stubGlobal("MediaRecorder", FakeRecorder);
	vi.stubGlobal("AudioContext", FakeAudioContext);
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) },
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).endsWith("/api/transcribe")) {
				if (hold) await new Promise<void>((resolve) => (release = resolve));
				return Response.json({ text: "run the tests again" });
			}
			return new Response("{}", { status: 200 });
		})
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	error.set(undefined);
	sidePane.reset();
	document.body.innerHTML = "";
});

const model = { id: "m", name: "M", providers: [] } as never;

async function mount(
	onmessage: (content: string, opts?: { dictated?: boolean }) => void,
	data: Record<string, unknown> = {}
) {
	await browserPage.viewport(1280, 800);
	return renderWithApp(
		ChatWindow,
		{
			messages: [],
			models: [model],
			currentModel: model,
			conversationTitle: "T",
			onmessage,
		},
		{
			page: {
				route: { id: "/conversation/[id]" },
				params: { id: "conv-voice" },
				data: { transcriptionEnabled: true, ...data },
			},
			context: new Map<unknown, unknown>([
				["settings", writable({ directPaste: false })],
				[CONVERSATIONS_CONTEXT_KEY, { list: [] }],
			]),
		}
	);
}

/** A real click on the button, whatever floats over it in the cut-down test layout. */
async function press(name: string | RegExp) {
	const button = browserPage.getByRole("button", { name });
	await expect.element(button).toBeVisible();
	(button.element() as HTMLElement).click();
}

const box = () => document.querySelector("textarea") as HTMLTextAreaElement;

async function record() {
	await press("Start voice recording");
	await expect.element(browserPage.getByTestId("recording-timer")).toBeVisible();
	await press(/stop and transcribe/i);
}

describe("the model transcript in the chat composer", () => {
	it("goes into the composer on stop, and is not sent", async () => {
		const onmessage = vi.fn();
		await mount(onmessage);
		await record();
		await expect.poll(() => box()?.value).toBe("run the tests again");
		expect(onmessage).not.toHaveBeenCalled();
	});

	it("shows Transcribing… in the composer while it waits, and keeps what was typed", async () => {
		const onmessage = vi.fn();
		await mount(onmessage);
		hold = true;
		await record();
		await expect.element(browserPage.getByPlaceholder("Transcribing…")).toBeVisible();
		// Typed during the wait: kept.
		await browserPage.getByPlaceholder("Transcribing…").fill("note:");
		release?.();
		await expect.poll(() => box()?.value).toBe("note: run the tests again");
		expect(onmessage).not.toHaveBeenCalled();
	});

	it("inserts at the caret the recording started from", async () => {
		await mount(vi.fn());
		await browserPage.getByPlaceholder("Ask anything").fill("first last");
		box().focus();
		box().setSelectionRange(5, 5);
		await record();
		await expect.poll(() => box()?.value).toBe("first run the tests again last");
	});

	it("sends the message marked as dictated, after the person sends it", async () => {
		const onmessage = vi.fn();
		await mount(onmessage);
		await record();
		await expect.poll(() => box()?.value).toBe("run the tests again");
		await press("Send message");
		expect(onmessage).toHaveBeenCalledWith("run the tests again", { dictated: true });
	});

	it("keeps the mark when the text is edited before sending", async () => {
		const onmessage = vi.fn();
		await mount(onmessage);
		await record();
		await expect.poll(() => box()?.value).toBe("run the tests again");
		await browserPage.getByPlaceholder("Ask anything").fill("run the tests once more");
		await press("Send message");
		expect(onmessage).toHaveBeenCalledWith("run the tests once more", { dictated: true });
	});

	it("does not mark a message that was only typed", async () => {
		const onmessage = vi.fn();
		await mount(onmessage);
		await browserPage.getByPlaceholder("Ask anything").fill("typed only");
		await press("Send message");
		expect(onmessage).toHaveBeenCalledWith("typed only", undefined);
	});

	it("starts over once the box is emptied", async () => {
		const onmessage = vi.fn();
		await mount(onmessage);
		await record();
		await expect.poll(() => box()?.value).toBe("run the tests again");
		await browserPage.getByPlaceholder("Ask anything").fill("");
		await browserPage.getByPlaceholder("Ask anything").fill("typed after");
		await press("Send message");
		expect(onmessage).toHaveBeenCalledWith("typed after", undefined);
	});
});

describe("live dictation in the chat composer", () => {
	beforeEach(() => {
		vi.stubGlobal("AudioContext", stubLiveGlobals());
	});

	const mountLive = (onmessage = vi.fn()) => mount(onmessage, { transcriptionLive: true });
	const socket = () => FakeSocket.instances[0];
	async function startLive() {
		await press("Start voice recording");
		await vi.waitFor(() => expect(FakeWorkletNode.instances).toHaveLength(1));
		FakeWorkletNode.instances[0].audio();
	}

	it("grows the text in the composer, in order, and keeps the composer on screen", async () => {
		const onmessage = vi.fn();
		await mountLive(onmessage);
		await startLive();
		expect(box()).toBeTruthy();
		for (const piece of ["run ", "the ", "tests"]) {
			socket().serve(delta(piece));
		}
		await expect.poll(() => box()?.value).toBe("run the tests");
		socket().serve(delta(" again"));
		await expect.poll(() => box()?.value).toBe("run the tests again");
		expect(onmessage).not.toHaveBeenCalled();
		await expect.element(browserPage.getByTestId("recording-timer")).toBeVisible();
	});

	it("writes at the caret the dictation started from", async () => {
		await mountLive();
		await browserPage.getByPlaceholder("Ask anything").fill("first last");
		box().focus();
		box().setSelectionRange(5, 5);
		await startLive();
		socket().serve(delta("run the tests"));
		await expect.poll(() => box()?.value).toBe("first run the tests last");
	});

	it("never overwrites what the user types while dictating", async () => {
		await mountLive();
		await startLive();
		socket().serve(delta("run the"));
		await expect.poll(() => box()?.value).toBe("run the");
		await browserPage.getByPlaceholder("Ask anything").fill("run the (urgent)");
		socket().serve(delta(" tests"));
		await expect.poll(() => box()?.value).toBe("run the tests (urgent)");
		socket().serve(completed("run the tests."));
		await expect.poll(() => box()?.value).toContain("(urgent)");
	});

	it("stop waits for the final text, leaves it in the composer, and sends nothing", async () => {
		const onmessage = vi.fn();
		await mountLive(onmessage);
		await startLive();
		socket().serve(delta("run the tess"));
		await expect.poll(() => box()?.value).toBe("run the tess");
		await press(/stop dictating/i);
		await vi.waitFor(() => expect(socket().types).toContain("input_audio_buffer.commit"));
		// Still waiting on the final text: the recorder strip is still there.
		await expect.element(browserPage.getByTestId("recording-timer")).toBeVisible();
		socket().serve(completed("Run the tests."));
		await expect.poll(() => box()?.value).toBe("Run the tests.");
		await expect.element(browserPage.getByTestId("recording-timer")).not.toBeInTheDocument();
		expect(onmessage).not.toHaveBeenCalled();
	});

	it("sends the message marked as dictated, only when the user sends it", async () => {
		const onmessage = vi.fn();
		await mountLive(onmessage);
		await startLive();
		socket().serve(delta("run the tests"));
		await press(/stop dictating/i);
		await vi.waitFor(() => expect(socket().types).toContain("input_audio_buffer.commit"));
		socket().serve(completed("run the tests"));
		await expect.element(browserPage.getByRole("button", { name: "Send message" })).toBeVisible();
		await press("Send message");
		expect(onmessage).toHaveBeenCalledWith("run the tests", { dictated: true });
	});

	it("cannot be sent while the microphone is still live", async () => {
		const onmessage = vi.fn();
		await mountLive(onmessage);
		await startLive();
		socket().serve(delta("half a sentence"));
		await expect.poll(() => box()?.value).toBe("half a sentence");
		box().focus();
		box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
		expect(onmessage).not.toHaveBeenCalled();
	});

	it("keeps the text so far and says so when the connection breaks", async () => {
		const onmessage = vi.fn();
		await mountLive(onmessage);
		await startLive();
		socket().serve(delta("run the"));
		await expect.poll(() => box()?.value).toBe("run the");
		socket().drop();
		await expect.poll(() => get(error)).toMatch(/live dictation stopped.*text so far is kept/i);
		expect(box().value).toBe("run the");
		await expect.element(browserPage.getByTestId("recording-timer")).not.toBeInTheDocument();
		expect(onmessage).not.toHaveBeenCalled();
	});

	it("says the last words may be missing when the final text never comes", async () => {
		await mountLive();
		await startLive();
		socket().serve(delta("run the"));
		await press(/stop dictating/i);
		await vi.waitFor(() => expect(socket().types).toContain("input_audio_buffer.commit"), {
			timeout: 2000,
		});
		socket().drop();
		await expect.poll(() => get(error)).toMatch(/last words may be missing/i);
		expect(box().value).toBe("run the");
	});

	it("takes the dictated words back out on cancel", async () => {
		await mountLive();
		await browserPage.getByPlaceholder("Ask anything").fill("keep this");
		await startLive();
		socket().serve(delta("dictated"));
		await expect.poll(() => box()?.value).toBe("keep this dictated");
		await press("Cancel recording");
		await expect.poll(() => box()?.value).toBe("keep this");
	});

	it("records a file for this recording when live mode cannot start", async () => {
		FakeSocket.failOpen = true;
		const onmessage = vi.fn();
		await mountLive(onmessage);
		await press("Start voice recording");
		await expect
			.element(browserPage.getByRole("button", { name: /stop and transcribe/i }))
			.toBeVisible();
		await press(/stop and transcribe/i);
		await expect.poll(() => box()?.value).toBe("run the tests again");
		expect(onmessage).not.toHaveBeenCalled();
		await press("Send message");
		expect(onmessage).toHaveBeenCalledWith("run the tests again", { dictated: true });
	});

	it("without a live model the microphone records a file, as before", async () => {
		await mount(vi.fn(), { transcriptionLive: false });
		await press("Start voice recording");
		await expect.element(browserPage.getByTestId("recording-timer")).toBeVisible();
		expect(FakeSocket.instances).toHaveLength(0);
		await press(/stop and transcribe/i);
		await expect.poll(() => box()?.value).toBe("run the tests again");
	});
});
