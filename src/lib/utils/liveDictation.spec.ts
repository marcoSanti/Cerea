import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#lib/utils/base.ts", () => ({ base: "/chat" }));

import { DictationWriter, LiveDictation, LiveTranscript, pcmToBase64 } from "./liveDictation";
import { dictationAnchor } from "./dictation";
import { LIVE_COMPLETED_EVENT, LIVE_DELTA_EVENT } from "#lib/types/liveTranscription.ts";
import {
	FakeSocket,
	FakeWorkletNode,
	completed,
	delta,
	stubLiveGlobals,
} from "./liveDictation.testutil";

describe("LiveTranscript", () => {
	it("appends deltas in the order they arrive", () => {
		const t = new LiveTranscript();
		for (const piece of ["Hel", "lo ", "wor", "ld"]) t.handle(delta(piece));
		expect(t.text).toBe("Hello world");
	});

	it("a completed event replaces the segment it ends, and the next one follows it", () => {
		const t = new LiveTranscript();
		t.handle(delta("helo wrld"));
		expect(t.handle(completed("Hello world."))).toBe(true);
		expect(t.text).toBe("Hello world.");
		t.handle(delta("and more"));
		expect(t.text).toBe("Hello world. and more");
	});

	it("ignores other events", () => {
		const t = new LiveTranscript();
		expect(t.handle({ type: "session.created" })).toBe(false);
		expect(t.handle({ type: "error", error: {} })).toBe(false);
		expect(t.text).toBe("");
	});
});

describe("DictationWriter", () => {
	const writer = (value: string, at: number) => {
		const w = new DictationWriter(dictationAnchor(value, at, at));
		return Object.assign(w, {
			/** `apply`, for the cases that must write something. */
			put(draft: string, text: string) {
				const r = w.apply(draft, text);
				if (!r) throw new Error("nothing was written");
				return r;
			},
		});
	};

	it("grows the text at the caret the dictation started from", () => {
		const w = writer("first last", 5);
		const a = w.put("first last", "run");
		expect(a.value).toBe("first run last");
		const b = w.put(a.value, "run the tests");
		expect(b.value).toBe("first run the tests last");
		expect(b.caret).toBe("first run the tests".length);
	});

	it("replaces a revised hypothesis instead of repeating it", () => {
		const w = writer("", 0);
		const a = w.put("", "helo");
		expect(w.put(a.value, "hello world").value).toBe("hello world");
	});

	it("writes nothing for an empty transcript", () => {
		expect(writer("abc", 3).apply("abc", "")).toBeNull();
	});

	it("keeps what the user typed after the dictated words; the dictation goes on right after its own words", () => {
		const w = writer("", 0);
		let draft = w.put("", "run the").value;
		draft += " (urgent)"; // typed meanwhile
		const next = w.put(draft, "run the tests now");
		expect(next.value).toBe("run the tests now (urgent)");
	});

	it("keeps what the user typed in the middle, around the anchor, and the text after it", () => {
		const w = writer("start end", 5);
		let draft = w.put("start end", "one").value; // "start one end"
		draft = draft.replace("end", "end!!"); // typed after
		draft = "Note: " + draft; // typed before
		const next = w.put(draft, "one two");
		expect(next.value).toBe("Note: start one two end!!");
	});

	it("keeps a corrected dictated word and appends only what is new", () => {
		const w = writer("", 0);
		let draft = w.put("", "send it to bob").value;
		draft = draft.replace("bob", "Rob");
		expect(w.put(draft, "send it to bob today").value).toBe("send it to Rob today");
	});

	it("never loses typing even when the draft was replaced wholesale", () => {
		const w = writer("", 0);
		const first = w.put("", "hello").value;
		expect(first).toBe("hello");
		const next = w.put("something else entirely", "hello there");
		expect(next.value.startsWith("something else entirely")).toBe(true);
		expect(next.value).toContain("there");
	});

	it("lands the final words after a delta and typing: the completed text merges with what the user typed", () => {
		const w = writer("", 0);
		const t = new LiveTranscript();
		t.handle({ type: LIVE_DELTA_EVENT, delta: "The launch is on Tuesday, " });
		let draft = w.put("", t.text).value;
		draft += " (typed)";
		// The completed event carries the whole transcript, the delta text plus the last words.
		t.handle({
			type: LIVE_COMPLETED_EVENT,
			transcript: "The launch is on Tuesday, said the mock voice.",
		});
		expect(w.put(draft, t.text).value).toBe(
			"The launch is on Tuesday, said the mock voice. (typed)"
		);
	});

	it("does not bring back words the user's own edit removed (a replace of the box counts as the user's text)", () => {
		const w = writer("", 0);
		let draft = w.put("", "The launch is on Tuesday,").value;
		draft = w.put(draft, "The launch is on Tuesday, said the mock voice.").value;
		// The box is replaced wholesale with a value that lacks the last words (e.g. a stale read).
		draft = "The launch is on Tuesday, (typed)";
		expect(w.apply(draft, "The launch is on Tuesday, said the mock voice.")).toBeNull();
	});

	it("takes the dictation back out on cancel when the draft is untouched, never when edited", () => {
		const w = writer("keep this", 9);
		const a = w.put("keep this", "dictated").value;
		expect(a).toBe("keep this dictated");
		expect(w.revert(a)).toBe("keep this");
		expect(w.revert(a + "!")).toBeNull();
	});
});

describe("LiveDictation", () => {
	let Context: ReturnType<typeof stubLiveGlobals>;
	beforeEach(() => {
		Context = stubLiveGlobals();
		vi.stubGlobal("location", { href: "https://chat.example/chat/c/1" });
	});
	afterEach(() => vi.unstubAllGlobals());

	async function started(over: ConstructorParameters<typeof LiveDictation>[1] = {}) {
		const texts: string[] = [];
		const onfail = vi.fn();
		const d = new LiveDictation({ ontext: (t) => texts.push(t), onfail }, over);
		await d.open();
		const context = new Context() as unknown as AudioContext;
		await d.capture(context, { connect() {} } as unknown as MediaStreamAudioSourceNode);
		const socket = FakeSocket.instances.at(-1);
		const node = FakeWorkletNode.instances.at(-1);
		if (!socket || !node) throw new Error("live dictation did not start");
		return { d, texts, onfail, socket, node };
	}

	it("opens Cerea's own socket under the base path, on the page's origin", async () => {
		const { socket } = await started({ language: "it" });
		expect(socket.url).toBe("wss://chat.example/chat/api/transcribe/live?language=it");
	});

	it("streams the worklet's pcm16 as base64 append events", async () => {
		const { socket, node } = await started();
		node.audio(4800);
		node.audio(4800);
		expect(socket.types).toEqual(["input_audio_buffer.append", "input_audio_buffer.append"]);
		const first = JSON.parse(socket.sent[0]);
		expect(Buffer.from(first.audio, "base64")).toHaveLength(4800);
		expect(node.options).toMatchObject({ processorOptions: { targetRate: 24000 } });
	});

	it("reports the text after each event, in order", async () => {
		const { texts, socket } = await started();
		socket.serve(delta("run "));
		socket.serve(delta("the tests"));
		expect(texts).toEqual(["run", "run the tests"]);
	});

	it("on stop: commits, waits for the final text, then closes", async () => {
		const { d, socket, node } = await started();
		node.audio();
		socket.serve(delta("run the tess"));
		let result: { text: string; complete: boolean } | undefined;
		const released = vi.fn();
		const pending = d.stop(released).then((r) => (result = r));
		await vi.waitFor(() => expect(socket.types).toContain("input_audio_buffer.commit"));
		expect(released).toHaveBeenCalledTimes(1);
		// Still waiting: the final text has not arrived.
		await Promise.resolve();
		expect(result).toBeUndefined();
		socket.serve(completed("Run the tests."));
		await pending;
		expect(result).toEqual({ text: "Run the tests.", complete: true });
		expect(socket.closedWith).toBe(1000);
		// The commit followed every chunk of audio.
		expect(socket.types.at(-2)).toBe("input_audio_buffer.commit");
	});

	it("gives up waiting after the timeout and keeps the text so far", async () => {
		const { d, socket, node } = await started({ finalTimeoutMs: 30 });
		node.audio();
		socket.serve(delta("so far"));
		expect(await d.stop()).toEqual({ text: "so far", complete: false });
	});

	it("sends no commit for a session with no audio", async () => {
		const { d, socket } = await started();
		expect(await d.stop()).toEqual({ text: "", complete: true });
		expect(socket.types).not.toContain("input_audio_buffer.commit");
	});

	it("a dropped socket (whatever the close code) fails the session and keeps the text", async () => {
		const { d, socket, onfail } = await started();
		socket.serve(delta("kept"));
		socket.drop();
		expect(onfail).toHaveBeenCalledTimes(1);
		expect(d.text).toBe("kept");
	});

	it("an error event or a gateway extension event while dictating is not a failure", async () => {
		const { d, socket, onfail } = await started();
		socket.serve(delta("kept"));
		socket.serve({ type: "error", error: { code: "x", message: "x" } });
		socket.serve({ type: "pystino.transcription.usage", usage: { seconds: 3 } });
		socket.serve({ type: "conversation.item.input_audio_transcription.failed" });
		expect(onfail).not.toHaveBeenCalled();
		expect(d.text).toBe("kept");
	});

	it("asks the gateway to end the session cleanly once the final text is in", async () => {
		const { d, socket, node } = await started();
		node.audio();
		const pending = d.stop();
		await vi.waitFor(() => expect(socket.types).toContain("input_audio_buffer.commit"));
		socket.serve(completed("Done."));
		await pending;
		expect(socket.types.at(-1)).toBe("pystino.session.end");
	});

	it("a drop after Stop is not a failure", async () => {
		const { d, socket, node, onfail } = await started();
		node.audio();
		const pending = d.stop();
		await vi.waitFor(() => expect(socket.types).toContain("input_audio_buffer.commit"));
		socket.drop();
		expect((await pending).complete).toBe(false);
		expect(onfail).not.toHaveBeenCalled();
	});

	it("rejects open() when the socket cannot be opened, so the caller records a file", async () => {
		FakeSocket.failOpen = true;
		const d = new LiveDictation({ ontext: vi.fn(), onfail: vi.fn() });
		await expect(d.open()).rejects.toThrow();
	});

	it("abort closes the socket and sends nothing more", async () => {
		const { d, socket, node, onfail } = await started();
		d.abort();
		node.audio();
		expect(socket.sent).toHaveLength(0);
		expect(socket.closedWith).toBe(1000);
		expect(onfail).not.toHaveBeenCalled();
	});
});

describe("pcmToBase64", () => {
	it("round-trips bytes, including large buffers", () => {
		const bytes = new Uint8Array(100_000).map((_, i) => i % 251);
		expect(Buffer.from(pcmToBase64(bytes.buffer), "base64")).toEqual(Buffer.from(bytes));
	});
});
