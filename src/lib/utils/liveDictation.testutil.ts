/** Fakes for live dictation tests: a socket the test drives, and the audio pieces it needs. */
import { vi } from "vitest";

export class FakeSocket {
	static instances: FakeSocket[] = [];
	static failOpen = false;
	static OPEN = 1;
	readyState = 0;
	sent: string[] = [];
	closedWith: number | null = null;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	constructor(public url: string) {
		FakeSocket.instances.push(this);
		queueMicrotask(() => {
			if (FakeSocket.failOpen) {
				this.readyState = 3;
				this.onerror?.();
				this.onclose?.();
			} else {
				this.readyState = 1;
				this.onopen?.();
			}
		});
	}
	send(data: string) {
		this.sent.push(data);
	}
	close(code?: number) {
		this.readyState = 3;
		this.closedWith = code ?? null;
	}
	/** The gateway's event, as it arrives through the proxy. */
	serve(event: Record<string, unknown>) {
		this.onmessage?.({ data: JSON.stringify(event) });
	}
	/** The connection drops. */
	drop() {
		this.readyState = 3;
		this.onclose?.();
	}
	get types(): string[] {
		return this.sent.map((s) => JSON.parse(s).type);
	}
	static reset() {
		FakeSocket.instances = [];
		FakeSocket.failOpen = false;
	}
}

export class FakeWorkletNode {
	static instances: FakeWorkletNode[] = [];
	port = {
		onmessage: null as ((event: { data: ArrayBuffer }) => void) | null,
		posted: [] as unknown[],
		postMessage(message: unknown) {
			this.posted.push(message);
		},
	};
	constructor(
		public context: unknown,
		public name: string,
		public options: unknown
	) {
		FakeWorkletNode.instances.push(this);
	}
	connect() {}
	disconnect() {}
	/** 100 ms of audio from the worklet. */
	audio(bytes = 4800) {
		this.port.onmessage?.({ data: new Int16Array(bytes / 2).buffer });
	}
}

export const delta = (text: string) => ({
	type: "conversation.item.input_audio_transcription.delta",
	delta: text,
});
export const completed = (text: string) => ({
	type: "conversation.item.input_audio_transcription.completed",
	transcript: text,
});

/** An AudioContext with the worklet and gain pieces live capture uses. */
export function fakeAudioContextClass(over: { addModule?: () => Promise<void> } = {}) {
	return class {
		destination = {};
		audioWorklet = { addModule: over.addModule ?? vi.fn(async () => {}) };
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
		createGain() {
			return { gain: { value: 1 }, connect() {}, disconnect() {} };
		}
		close() {}
	};
}

export function stubLiveGlobals(over: { addModule?: () => Promise<void> } = {}) {
	FakeSocket.reset();
	FakeWorkletNode.instances = [];
	vi.stubGlobal("WebSocket", FakeSocket);
	vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
	return fakeAudioContextClass(over);
}
