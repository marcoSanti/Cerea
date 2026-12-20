/**
 * Live dictation in the composer (ADR 0146): the microphone is streamed as pcm16 to
 * Cerea's own socket (`/api/transcribe/live`, which relays it to the gateway as the
 * signed-in user) and the transcript grows in the draft while the user speaks.
 *
 * Three parts, each testable alone:
 * - `LiveTranscript` turns the OpenAI Realtime events into the text so far;
 * - `DictationWriter` writes that text into the draft at the dictation anchor and never
 *   overwrites what the user typed meanwhile;
 * - `LiveDictation` owns the socket and the audio capture (an AudioWorklet that
 *   resamples to the session's rate), and the Stop handshake (commit, wait for the
 *   final text, with a timeout).
 */
import { base } from "#lib/utils/base.ts";
import { composeDictation, type DictationAnchor } from "#lib/utils/dictation.ts";
import {
	LIVE_COMPLETED_EVENT,
	LIVE_DELTA_EVENT,
	LIVE_FAILED_EVENT,
	LIVE_FINAL_TIMEOUT_MS,
	LIVE_SAMPLE_RATE,
	LIVE_TRANSCRIBE_PATH,
} from "#lib/types/liveTranscription.ts";

// -- the transcript ------------------------------------------------------------------

/** The text so far: finished segments, then the one still being spoken. Deltas append; a
 * `completed` event replaces the segment it ends with the full transcript. */
export class LiveTranscript {
	private done: string[] = [];
	private open = "";

	/** True when the event changed the text. */
	handle(event: {
		type?: unknown;
		delta?: unknown;
		transcript?: unknown;
		error?: unknown;
	}): boolean {
		if (event.type === LIVE_DELTA_EVENT && typeof event.delta === "string") {
			this.open += event.delta;
			return event.delta.length > 0;
		}
		if (event.type === LIVE_COMPLETED_EVENT && typeof event.transcript === "string") {
			const before = this.text;
			const piece = event.transcript.trim();
			if (piece) this.done.push(piece);
			this.open = "";
			return this.text !== before;
		}
		return false;
	}

	get text(): string {
		const open = this.open.trim();
		return [...this.done, ...(open ? [open] : [])].join(" ");
	}
}

// -- writing into the draft ----------------------------------------------------------

function commonPrefix(a: string, b: string): number {
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	return i;
}

/**
 * Puts the growing transcript into the draft. While the draft is exactly what this wrote
 * last, the dictated text is rebuilt at the anchor from the whole transcript (so a
 * revised word is replaced, never duplicated). The moment the user has typed or edited,
 * what is there is theirs: the dictated text so far is left as it stands, and only the
 * words that arrive after that are added, after it.
 */
export class DictationWriter {
	private anchor: DictationAnchor;
	private lastWritten: string | null = null;
	/** What the last write put between the anchor's two halves. */
	private span = "";
	/** The transcript already folded into the draft by an edit: only what follows is added. */
	private consumed = "";
	private touched = false;
	/** The transcript the last write carried. */
	private lastTranscript = "";

	constructor(anchor: DictationAnchor) {
		this.anchor = anchor;
	}

	/** Whether any dictated text was written. */
	get wrote(): boolean {
		return this.touched;
	}

	apply(draft: string, transcript: string): { value: string; caret: number } | null {
		const text = transcript.trim();
		if (this.lastWritten !== null && draft !== this.lastWritten) this.keepEdits(draft);
		const fresh = text.slice(commonPrefix(this.consumed, text));
		if (!fresh.trim() && this.lastWritten === null) return null;
		const result = composeDictation(this.anchor, fresh);
		this.lastWritten = result.value;
		this.span = result.value.slice(
			this.anchor.before.length,
			result.value.length - this.anchor.after.length
		);
		this.touched = this.touched || Boolean(fresh.trim());
		this.lastTranscript = text;
		return result;
	}

	private keepEdits(draft: string) {
		const { before, after } = this.anchor;
		// The words this wrote, wherever the user's typing has moved them: what is around them
		// (typed before or after) is theirs, and the dictation goes on right after the words.
		const at = this.span ? draft.indexOf(this.span) : -1;
		if (at >= 0 && draft.indexOf(this.span, at + 1) < 0) {
			const end = at + this.span.length;
			this.anchor = { before: draft.slice(0, end), after: draft.slice(end) };
		} else if (
			draft.length >= before.length + after.length &&
			draft.startsWith(before) &&
			draft.endsWith(after)
		) {
			// The words themselves were edited: whatever sits between the two ends is kept as it is.
			this.anchor = { before: draft.slice(0, draft.length - after.length), after };
		} else {
			this.anchor = { before: draft, after: "" };
		}
		this.consumed = this.lastTranscript;
		this.lastWritten = null;
		this.span = "";
	}

	/** The draft as it was before dictation, when the user has not touched it since (else null). */
	revert(draft: string): string | null {
		if (this.lastWritten === null || draft !== this.lastWritten) return null;
		return this.anchor.before + this.anchor.after;
	}
}

// -- audio capture ------------------------------------------------------------------

/** Runs in the audio thread: resamples (linear) to the session's rate and posts 100 ms of pcm16. */
const WORKLET_SOURCE = `
class PcmCapture extends AudioWorkletProcessor {
	constructor(options) {
		super();
		this.ratio = sampleRate / options.processorOptions.targetRate;
		this.chunk = Math.round(options.processorOptions.targetRate / 10);
		this.out = new Int16Array(this.chunk);
		this.filled = 0;
		this.pos = 0;
		this.last = 0;
		this.port.onmessage = (event) => {
			if (event.data === "flush") this.flush();
		};
	}
	push(sample) {
		const clipped = Math.max(-1, Math.min(1, sample));
		this.out[this.filled++] = clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff;
		if (this.filled === this.chunk) {
			this.port.postMessage(this.out.buffer, [this.out.buffer]);
			this.out = new Int16Array(this.chunk);
			this.filled = 0;
		}
	}
	process(inputs) {
		const input = inputs[0] && inputs[0][0];
		if (!input) return true;
		for (let i = 0; i < input.length; i++) {
			const sample = input[i];
			while (this.pos < 1) {
				this.push(this.last + (sample - this.last) * this.pos);
				this.pos += this.ratio;
			}
			this.pos -= 1;
			this.last = sample;
		}
		return true;
	}
	flush() {
		if (!this.filled) return;
		this.port.postMessage(this.out.slice(0, this.filled).buffer);
		this.filled = 0;
	}
}
registerProcessor("pcm-capture", PcmCapture);
`;

/** pcm16 bytes as base64, the form `input_audio_buffer.append` carries. */
export function pcmToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

// -- the session ---------------------------------------------------------------------

export interface LiveDictationHandlers {
	/** The whole transcript so far, after every change. */
	ontext: (text: string) => void;
	/** The socket failed or closed while dictating (not after Stop): keep the text. */
	onfail: () => void;
}

export interface LiveDictationOptions {
	language?: string;
	/** Seam for tests; the browser's `WebSocket` otherwise. */
	socketFactory?: (url: string) => WebSocket;
	finalTimeoutMs?: number;
}

export function liveSocketUrl(language?: string): string {
	const url = new URL(
		`${base}${LIVE_TRANSCRIBE_PATH}`,
		globalThis.location?.href ?? "http://localhost/"
	);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	if (language) url.searchParams.set("language", language);
	return url.toString();
}

/** One live dictation: open the socket, feed it audio, then finish with Stop. */
export class LiveDictation {
	private socket: WebSocket | null = null;
	private node: AudioWorkletNode | null = null;
	private sink: GainNode | null = null;
	private readonly transcript = new LiveTranscript();
	private sentAudio = false;
	private stopping = false;
	private ended = false;
	private waiter: ((complete: boolean) => void) | null = null;
	private timeout: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly handlers: LiveDictationHandlers,
		private readonly options: LiveDictationOptions = {}
	) {}

	get text(): string {
		return this.transcript.text;
	}

	/** Resolves once the socket is open; rejects when it could not be (the caller records a file). */
	open(): Promise<void> {
		return new Promise((resolve, reject) => {
			let opened = false;
			let socket: WebSocket;
			try {
				socket = (this.options.socketFactory ?? ((u) => new WebSocket(u)))(
					liveSocketUrl(this.options.language)
				);
			} catch (err) {
				reject(err);
				return;
			}
			this.socket = socket;
			socket.onopen = () => {
				opened = true;
				resolve();
			};
			socket.onmessage = (message) => this.onMessage(message.data);
			socket.onerror = () => {
				if (!opened) reject(new Error("socket"));
			};
			socket.onclose = () => {
				if (!opened) {
					reject(new Error("closed"));
					return;
				}
				this.finish(false, !this.stopping);
			};
		});
	}

	/** Starts feeding the microphone. The context's own rate is resampled in the worklet. */
	async capture(context: AudioContext, source: MediaStreamAudioSourceNode): Promise<void> {
		const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
		const url = URL.createObjectURL(blob);
		try {
			await context.audioWorklet.addModule(url);
		} finally {
			URL.revokeObjectURL(url);
		}
		const node = new AudioWorkletNode(context, "pcm-capture", {
			processorOptions: { targetRate: LIVE_SAMPLE_RATE },
			numberOfOutputs: 1,
			outputChannelCount: [1],
		});
		node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => this.sendAudio(event.data);
		// Some engines only run a node that reaches the destination: through a muted gain.
		const sink = context.createGain();
		sink.gain.value = 0;
		source.connect(node);
		node.connect(sink);
		sink.connect(context.destination);
		this.node = node;
		this.sink = sink;
	}

	private sendAudio(buffer: ArrayBuffer): void {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN || this.ended) return;
		this.sentAudio = true;
		socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio: pcmToBase64(buffer) }));
	}

	private onMessage(data: unknown): void {
		if (typeof data !== "string") return;
		let event: { type?: unknown; delta?: unknown; transcript?: unknown };
		try {
			event = JSON.parse(data);
		} catch {
			return;
		}
		if (this.transcript.handle(event)) this.handlers.ontext(this.transcript.text);
		// While dictating an `error` event does not end the session (a close follows when it
		// must); the gateway's extension events (`pystino.*`) are ignored.
		if (!this.stopping) return;
		// After Stop: the final text, or a refusal of the (empty) commit, ends the wait.
		if (event.type === LIVE_COMPLETED_EVENT) this.finish(true, false);
		else if (event.type === "error" || event.type === LIVE_FAILED_EVENT) this.finish(false, false);
	}

	/**
	 * Stop: flush the last audio, commit, and wait (up to the timeout) for the final text.
	 * `afterCapture` runs once nothing more will be read from the microphone.
	 * `complete` is false when the wait ran out or the socket went away first.
	 */
	async stop(afterCapture?: () => void): Promise<{ text: string; complete: boolean }> {
		if (this.stopping || this.ended) return { text: this.text, complete: false };
		this.stopping = true;
		// The worklet's last partial chunk comes back over its port; give it a moment so the
		// commit never overtakes the audio.
		this.node?.port.postMessage("flush");
		await new Promise((resolve) => setTimeout(resolve, 60));
		this.detach();
		// The microphone is no longer needed: the caller releases it before the wait for the final text.
		afterCapture?.();
		const socket = this.socket;
		if (this.ended || !socket || socket.readyState !== WebSocket.OPEN || !this.sentAudio) {
			const complete = !this.ended && this.sentAudio === false;
			this.finish(complete, false);
			return { text: this.text, complete };
		}
		return new Promise((resolve) => {
			this.waiter = (complete) => resolve({ text: this.text, complete });
			this.timeout = setTimeout(
				() => this.finish(false, false),
				this.options.finalTimeoutMs ?? LIVE_FINAL_TIMEOUT_MS
			);
			socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
		});
	}

	/** Ends it now and drops the audio not yet sent (cancel, unmount). */
	abort(): void {
		this.stopping = true;
		this.detach();
		this.finish(false, false);
	}

	private detach(): void {
		if (this.node) {
			try {
				this.node.disconnect();
				this.sink?.disconnect();
			} catch {
				/* already gone */
			}
			this.node = null;
			this.sink = null;
		}
	}

	private finish(complete: boolean, failed: boolean): void {
		if (this.ended) return;
		this.ended = true;
		if (this.timeout) clearTimeout(this.timeout);
		// A finished session asks the gateway to close it cleanly (and report its cost).
		if (complete && this.socket?.readyState === WebSocket.OPEN) {
			try {
				this.socket.send(JSON.stringify({ type: "pystino.session.end" }));
			} catch {
				/* going away */
			}
		}
		this.close();
		if (failed) this.handlers.onfail();
		this.waiter?.(complete);
		this.waiter = null;
	}

	private close(): void {
		const socket = this.socket;
		this.socket = null;
		if (!socket) return;
		socket.onmessage = null;
		socket.onerror = null;
		socket.onclose = null;
		try {
			socket.close(1000);
		} catch {
			/* already closed */
		}
	}
}
