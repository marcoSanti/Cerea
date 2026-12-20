/** The agent composer has the same dictation as chat: the recorder when the administrator chose the model. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writable } from "svelte/store";
import { page as browserPage } from "vitest/browser";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import AgentComposer from "./AgentComposer.svelte";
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
vi.mock("#lib/codeApi.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/codeApi.ts")>()),
	listAgentCommands: async () => ({ commands: [] }),
	// The context meter reads this on mount; the test counts only its own fetches.
	getAgentGatewayUsage: async () => ({ available: false }),
}));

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

let fetched: { url: string; type: string | null }[] = [];

beforeEach(() => {
	fetched = [];
	sent.mockClear();
	vi.stubGlobal("MediaRecorder", FakeRecorder);
	vi.stubGlobal("AudioContext", FakeAudioContext);
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop() {} }] })) },
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			fetched.push({
				url: String(input),
				type: new Headers(init?.headers).get("content-type"),
			});
			return Response.json({ text: "run the tests again" });
		})
	);
	for (let i = localStorage.length - 1; i >= 0; i--) {
		const key = localStorage.key(i);
		if (key?.startsWith("cerea:composer-draft:")) localStorage.removeItem(key);
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

const sent = vi.fn(async () => {});

function mount(transcriptionEnabled: boolean, transcriptionLive = false) {
	const store = writable({ directPaste: false });
	return renderWithApp(
		AgentComposer,
		{
			deviceId: "d1",
			agentId: "a1",
			agent: null,
			running: false,
			steerSupported: true,
			onsend: sent,
			onstop: async () => true,
			onchanged: () => {},
		},
		{
			page: { data: { transcriptionEnabled, transcriptionLive } },
			context: new Map<unknown, unknown>([["settings", { subscribe: store.subscribe }]]),
		}
	);
}

for (const [label, width] of [
	["desktop", 1200],
	["mobile", 400],
] as const) {
	describe(`AgentComposer dictation by the model (${label})`, () => {
		it("has the microphone when the model option is on, and records into the draft", async () => {
			await browserPage.viewport(width, 800);
			await mount(true);
			await browserPage.getByRole("button", { name: "Start voice recording" }).click();
			await expect.element(browserPage.getByTestId("recording-timer")).toBeVisible();
			await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
			await expect
				.poll(() => fetched.filter((f) => f.url.endsWith("/api/transcribe")).length)
				.toBe(1);
			expect(fetched[0].type).toBe("audio/webm");
			// Never sent by the recorder, on any device: the text lands in the box.
			await expect
				.element(browserPage.getByPlaceholder(/./).first())
				.toHaveValue("run the tests again");
			expect(sent).not.toHaveBeenCalled();
		});

		it("has no microphone when the model option is off", async () => {
			await browserPage.viewport(width, 800);
			await mount(false);
			expect(document.querySelector('button[aria-label="Start voice recording"]')).toBeNull();
		});
	});
}

for (const [label, width] of [
	["desktop", 1200],
	["mobile", 400],
] as const) {
	describe(`AgentComposer live dictation (${label})`, () => {
		beforeEach(() => {
			vi.stubGlobal("AudioContext", stubLiveGlobals());
		});
		const box = () => document.querySelector("textarea") as HTMLTextAreaElement;
		const press = async (name: string | RegExp) => {
			const button = browserPage.getByRole("button", { name });
			await expect.element(button).toBeVisible();
			(button.element() as HTMLElement).click();
		};

		it("grows the text in the composer, keeps what was typed, and never sends", async () => {
			await browserPage.viewport(width, 800);
			await mount(true, true);
			await press("Start voice recording");
			await vi.waitFor(() => expect(FakeWorkletNode.instances).toHaveLength(1));
			FakeWorkletNode.instances[0].audio();
			const socket = FakeSocket.instances[0];
			socket.serve(delta("run the"));
			await expect.poll(() => box()?.value).toBe("run the");
			await browserPage.getByPlaceholder(/./).first().fill("run the (urgent)");
			socket.serve(delta(" tests"));
			await expect.poll(() => box()?.value).toBe("run the tests (urgent)");
			await press(/stop dictating/i);
			await vi.waitFor(() => expect(socket.types).toContain("input_audio_buffer.commit"));
			socket.serve(completed("run the tests"));
			await expect.element(browserPage.getByTestId("recording-timer")).not.toBeInTheDocument();
			expect(box().value).toBe("run the tests (urgent)");
			expect(sent).not.toHaveBeenCalled();
			// Nothing went to the file route.
			expect(fetched.filter((f) => f.url.endsWith("/api/transcribe"))).toHaveLength(0);
		});

		it("records a file for this recording when live mode cannot start", async () => {
			await browserPage.viewport(width, 800);
			await mount(true, true);
			FakeSocket.failOpen = true;
			await press("Start voice recording");
			await press(/stop and transcribe/i);
			await expect.poll(() => box()?.value).toBe("run the tests again");
			expect(sent).not.toHaveBeenCalled();
		});
	});
}
