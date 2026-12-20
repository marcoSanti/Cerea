import VoiceRecorder from "./VoiceRecorder.svelte";
import { render } from "vitest-browser-svelte";
import { page as browserPage } from "vitest/browser";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MAX_RECORDING_SECONDS } from "#lib/utils/dictation.ts";
import {
	FakeSocket,
	FakeWorkletNode,
	completed,
	delta,
	stubLiveGlobals,
} from "#lib/utils/liveDictation.testutil.ts";

/** A MediaRecorder that records whatever the test tells it to. */
class FakeRecorder {
	static instances: FakeRecorder[] = [];
	static isTypeSupported = () => true;
	state: "inactive" | "recording" = "inactive";
	ondataavailable: ((e: { data: Blob }) => void) | null = null;
	onstop: (() => void) | null = null;
	constructor(
		public stream: unknown,
		public options: unknown
	) {
		FakeRecorder.instances.push(this);
	}
	start() {
		this.state = "recording";
	}
	emit(bytes: number) {
		this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)], { type: "audio/webm" }) });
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

const tracks = { stop: vi.fn() };

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
	FakeRecorder.instances = [];
	tracks.stop.mockClear();
	vi.stubGlobal("MediaRecorder", FakeRecorder);
	vi.stubGlobal("AudioContext", FakeAudioContext);
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [tracks] })) },
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

const flush = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};

async function mount(over: Record<string, unknown> = {}) {
	const handlers = {
		oncancel: vi.fn(),
		onconfirm: vi.fn(),
		onerror: vi.fn(),
		onnotice: vi.fn(),
	};
	await render(VoiceRecorder, {
		...handlers,
		...over,
	} as never);
	return handlers;
}

describe("the microphone recorder", () => {
	it("records with MediaRecorder and shows a timer that counts up", async () => {
		await mount();
		await flush();
		expect(FakeRecorder.instances).toHaveLength(1);
		expect(FakeRecorder.instances[0].state).toBe("recording");
		await expect.element(browserPage.getByTestId("recording-timer")).toMatchTextContent("0:00");
		await vi.advanceTimersByTimeAsync(7_000);
		await expect.element(browserPage.getByTestId("recording-timer")).toMatchTextContent("0:07");
	});

	it("hands the recording over on confirm, and lets go of the microphone", async () => {
		const h = await mount();
		await flush();
		FakeRecorder.instances[0].emit(1000);
		await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
		await flush();
		expect(h.onconfirm).toHaveBeenCalledTimes(1);
		const blob = h.onconfirm.mock.calls[0][0] as Blob;
		expect(blob.size).toBe(1000);
		expect(blob.type).toBe("audio/webm");
		expect(tracks.stop).toHaveBeenCalled();
	});

	it("has one done control on a touch device too, which never sends", async () => {
		const h = await mount();
		await flush();
		FakeRecorder.instances[0].emit(10);
		expect(document.querySelector('button[aria-label="Send message"]')).toBeNull();
		await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
		await flush();
		expect(h.onconfirm).toHaveBeenCalledTimes(1);
	});

	it("says so when nothing was recorded", async () => {
		const h = await mount();
		await flush();
		await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
		await flush();
		expect(h.onerror).toHaveBeenCalledWith(expect.stringMatching(/nothing was recorded/i));
		expect(h.onconfirm).not.toHaveBeenCalled();
	});

	it("stops at the time limit, says so, and transcribes what there is", async () => {
		const h = await mount();
		await flush();
		FakeRecorder.instances[0].emit(500);
		vi.advanceTimersByTime((MAX_RECORDING_SECONDS + 1) * 1000);
		await flush();
		expect(h.onnotice).toHaveBeenCalledWith(expect.stringMatching(/stopped at 5 minutes/i));
		expect(h.onconfirm).toHaveBeenCalledTimes(1);
	});

	it("refuses a recording past the size the gateway takes", async () => {
		const h = await mount();
		await flush();
		FakeRecorder.instances[0].emit(25 * 1024 * 1024 + 1);
		await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
		await flush();
		expect(h.onerror).toHaveBeenCalledWith(expect.stringMatching(/too long to transcribe/i));
		expect(h.onconfirm).not.toHaveBeenCalled();
	});

	it("reports a blocked microphone", async () => {
		Object.defineProperty(navigator, "mediaDevices", {
			configurable: true,
			value: {
				getUserMedia: vi.fn(async () => {
					throw new DOMException("no", "NotAllowedError");
				}),
			},
		});
		const h = await mount();
		await flush();
		expect(h.onerror).toHaveBeenCalledWith(expect.stringMatching(/microphone blocked/i));
	});
});

describe("the recorder in live mode", () => {
	beforeEach(() => {
		const Context = stubLiveGlobals();
		vi.stubGlobal("AudioContext", Context);
	});

	async function mountLive() {
		const texts: string[] = [];
		const handlers = {
			oncancel: vi.fn(),
			onconfirm: vi.fn(),
			onerror: vi.fn(),
			onnotice: vi.fn(),
			onlivestop: vi.fn(),
			onlivefail: vi.fn(),
			onlivefallback: vi.fn(),
		};
		await render(VoiceRecorder, {
			...handlers,
			live: true,
			ontext: (t: string) => texts.push(t),
		} as never);
		return { ...handlers, texts };
	}

	const socket = () => FakeSocket.instances[0];
	const live = async () => {
		await vi.waitFor(() => expect(FakeWorkletNode.instances).toHaveLength(1));
	};

	it("streams the microphone and reports the text as it grows, with an announced copy", async () => {
		const h = await mountLive();
		await live();
		FakeWorkletNode.instances[0].audio();
		socket().serve(delta("run the "));
		socket().serve(delta("tests"));
		expect(h.texts).toEqual(["run the", "run the tests"]);
		await expect
			.element(browserPage.getByTestId("live-dictation-text"))
			.toMatchTextContent("run the tests");
		const region = document.querySelector('[data-testid="live-dictation-text"]');
		expect(region?.getAttribute("aria-live")).toBe("polite");
		// The file recorder was only a safety net while the socket opened.
		expect(FakeRecorder.instances[0].state).toBe("inactive");
	});

	it("stop waits for the final text, then hands it over: no file, nothing sent", async () => {
		const h = await mountLive();
		await live();
		FakeWorkletNode.instances[0].audio();
		socket().serve(delta("run the tess"));
		await browserPage.getByRole("button", { name: /stop dictating/i }).click();
		await vi.waitFor(() => expect(socket().types).toContain("input_audio_buffer.commit"));
		// Waiting: the strip is not done yet, and the microphone is already off.
		expect(h.onlivestop).not.toHaveBeenCalled();
		expect(tracks.stop).toHaveBeenCalled();
		socket().serve(completed("Run the tests."));
		await vi.waitFor(() => expect(h.onlivestop).toHaveBeenCalledTimes(1));
		expect(h.onlivestop).toHaveBeenCalledWith({ text: "Run the tests.", complete: true });
		expect(h.onconfirm).not.toHaveBeenCalled();
		expect(h.texts.at(-1)).toBe("Run the tests.");
	});

	it("falls back to a file for this recording when the socket cannot be opened", async () => {
		FakeSocket.failOpen = true;
		const h = await mountLive();
		await vi.waitFor(() => expect(h.onlivefallback).toHaveBeenCalledTimes(1));
		FakeRecorder.instances[0].emit(1000);
		await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
		await vi.waitFor(() => expect(h.onconfirm).toHaveBeenCalledTimes(1));
		expect((h.onconfirm.mock.calls[0][0] as Blob).size).toBe(1000);
		expect(h.onlivestop).not.toHaveBeenCalled();
	});

	it("falls back too when the worklet cannot be loaded", async () => {
		const Context = stubLiveGlobals({
			addModule: async () => {
				throw new Error("no worklets here");
			},
		});
		vi.stubGlobal("AudioContext", Context);
		const h = await mountLive();
		await vi.waitFor(() => expect(h.onlivefallback).toHaveBeenCalledTimes(1));
		expect(FakeSocket.instances[0].closedWith).toBe(1000);
		FakeRecorder.instances[0].emit(10);
		await browserPage.getByRole("button", { name: /stop and transcribe/i }).click();
		await vi.waitFor(() => expect(h.onconfirm).toHaveBeenCalledTimes(1));
	});

	it("tells the caller when the connection breaks, and lets go of the microphone", async () => {
		const h = await mountLive();
		await live();
		socket().serve(delta("so far"));
		socket().drop();
		await vi.waitFor(() => expect(h.onlivefail).toHaveBeenCalledTimes(1));
		expect(tracks.stop).toHaveBeenCalled();
		expect(h.texts.at(-1)).toBe("so far");
	});

	it("cancel ends the stream without a commit", async () => {
		const h = await mountLive();
		await live();
		await browserPage.getByRole("button", { name: /cancel recording/i }).click();
		await vi.waitFor(() => expect(h.oncancel).toHaveBeenCalledTimes(1));
		expect(socket().types).not.toContain("input_audio_buffer.commit");
		expect(socket().closedWith).toBe(1000);
	});
});
