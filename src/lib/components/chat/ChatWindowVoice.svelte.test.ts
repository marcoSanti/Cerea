/**
 * The model transcript goes into the composer first and is never sent by the
 * recorder; a message with spoken text goes out marked, one that was only typed
 * does not.
 */
import ChatWindow from "./ChatWindow.svelte";
import { renderWithApp } from "../__tests__/renderWithApp";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { writable } from "svelte/store";
import { page as browserPage } from "@vitest/browser/context";
import { CONVERSATIONS_CONTEXT_KEY } from "$lib/stores/conversations.svelte";
import { sidePane } from "$lib/stores/sidePane.svelte";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));
vi.mock("$lib/stores/mcpServers", async () => {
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
vi.mock("$lib/stores/mcpConnectors", async () => {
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
	sidePane.reset();
	document.body.innerHTML = "";
});

const model = { id: "m", name: "M", providers: [] } as never;

async function mount(onmessage: (content: string, opts?: { dictated?: boolean }) => void) {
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
				data: { transcriptionEnabled: true },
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
