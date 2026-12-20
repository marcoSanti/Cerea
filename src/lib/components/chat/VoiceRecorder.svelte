<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { onMount, onDestroy } from "svelte";
	import LucideX from "~icons/lucide/x";
	import LucideCheck from "~icons/lucide/check";
	import LucideLoaderCircle from "~icons/lucide/loader-circle";
	import AudioWaveform from "#lib/components/voice/AudioWaveform.svelte";
	import {
		MAX_RECORDING_BYTES,
		MAX_RECORDING_SECONDS,
		formatRecordingTime,
		dictationLanguage,
	} from "#lib/utils/dictation.ts";
	import { LiveDictation } from "#lib/utils/liveDictation.ts";
	import { LIVE_MAX_SESSION_MS } from "#lib/types/liveTranscription.ts";

	/**
	 * The recording strip that replaces the composer while the microphone is on. Its one
	 * confirming control stops the recording and hands the audio over; where the text goes
	 * (the composer, never a send) is the caller's. Transcribing happens back in the composer.
	 *
	 * With `live` (the transcription model has a live mode) the microphone is streamed instead
	 * and the text arrives through `ontext` while the user speaks; Stop ends with `onlivestop`.
	 * If the live socket cannot be opened the same recording carries on as a file (`onconfirm`).
	 */
	interface Props {
		oncancel: () => void;
		onconfirm: (audioBlob: Blob) => void;
		onerror: (message: string) => void;
		/** A message that is not a failure: the recording was ended at the time limit. */
		onnotice?: (message: string) => void;
		/** Live mode: the transcript so far, after every change. */
		live?: boolean;
		ontext?: (text: string) => void;
		/** Live mode: Stop finished. `complete` is false when the last words may be missing. */
		onlivestop?: (result: { text: string; complete: boolean }) => void;
		/** Live mode: the connection broke while dictating. The text so far is the caller's to keep. */
		onlivefail?: () => void;
		/** Live mode could not start; this recording is a file after all. */
		onlivefallback?: () => void;
	}

	let {
		oncancel,
		onconfirm,
		onerror,
		onnotice,
		live = false,
		ontext,
		onlivestop,
		onlivefail,
		onlivefallback,
	}: Props = $props();

	let dictation: LiveDictation | null = null;
	let liveActive = $state(false);
	let finishing = $state(false);
	let liveText = $state("");
	const limitSeconds = $derived(
		liveActive ? Math.round(LIVE_MAX_SESSION_MS / 1000) - 60 : MAX_RECORDING_SECONDS
	);

	let elapsed = $state(0);
	let timer: ReturnType<typeof setInterval> | null = null;
	let startedAt = 0;

	function startTimer() {
		startedAt = Date.now();
		elapsed = 0;
		timer = setInterval(() => {
			elapsed = Math.floor((Date.now() - startedAt) / 1000);
			// Past the limit the recording is ended and what there is gets transcribed.
			if (elapsed >= limitSeconds) {
				onnotice?.(m["chat.voice.limit"]({ minutes: Math.round(limitSeconds / 60) }));
				void handleConfirm();
			}
		}, 250);
	}

	function stopTimer() {
		if (timer !== null) clearInterval(timer);
		timer = null;
	}

	let mediaRecorder: MediaRecorder | null = $state(null);
	let audioChunks: Blob[] = $state([]);
	let analyser: AnalyserNode | null = $state(null);
	let frequencyData: Uint8Array = $state(new Uint8Array(32));
	let animationFrameId: number | null = $state(null);
	let audioContext: AudioContext | null = $state(null);
	let mediaStream: MediaStream | null = $state(null);

	function startVisualization() {
		function update() {
			if (analyser) {
				const data = new Uint8Array(analyser.frequencyBinCount);
				analyser.getByteFrequencyData(data);
				// Create new array to trigger Svelte reactivity
				frequencyData = data;
			}
			animationFrameId = requestAnimationFrame(update);
		}
		update();
	}

	function stopVisualization() {
		if (animationFrameId !== null) {
			cancelAnimationFrame(animationFrameId);
			animationFrameId = null;
		}
	}

	async function startRecording() {
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					channelCount: 1,
					sampleRate: 16000, // Whisper prefers 16kHz
					echoCancellation: true,
					noiseSuppression: true,
				},
			});

			mediaStream = stream;

			// Set up audio context for visualization
			audioContext = new AudioContext();
			const source = audioContext.createMediaStreamSource(stream);
			analyser = audioContext.createAnalyser();
			analyser.fftSize = 64; // Small for performance, gives 32 frequency bins
			analyser.smoothingTimeConstant = 0.4;
			source.connect(analyser);
			const micSource = source;
			frequencyData = new Uint8Array(analyser.frequencyBinCount);

			// Start MediaRecorder
			// Use webm/opus for broad browser support
			const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
				? "audio/webm;codecs=opus"
				: "audio/webm";

			mediaRecorder = new MediaRecorder(stream, { mimeType });
			audioChunks = [];

			mediaRecorder.ondataavailable = (e) => {
				if (e.data.size > 0) {
					audioChunks = [...audioChunks, e.data];
				}
			};

			mediaRecorder.start(100); // Collect data every 100ms
			startVisualization();
			startTimer();

			// Live: the recorder above is only the safety net while the socket opens (the first
			// words are kept for a file if it never does); once it is open it is dropped.
			if (live && audioContext) await startLive(audioContext, micSource);
		} catch (err) {
			if (err instanceof DOMException) {
				if (err.name === "NotAllowedError") {
					onerror(m["chat.voice.blocked"]());
				} else if (err.name === "NotFoundError") {
					onerror(m["chat.voice.not_found"]());
				} else {
					onerror(m["chat.voice.problem"]({ detail: err.message }));
				}
			} else {
				onerror(m["chat.voice.unusable"]());
			}
		}
	}

	async function startLive(context: AudioContext, source: MediaStreamAudioSourceNode) {
		const session = new LiveDictation(
			{
				ontext: (text) => {
					liveText = text;
					ontext?.(text);
				},
				onfail: () => {
					if (dictation !== session) return;
					dictation = null;
					liveActive = false;
					void releaseMicrophone();
					onlivefail?.();
				},
			},
			{ language: dictationLanguage() }
		);
		try {
			await session.open();
			await session.capture(context, source);
		} catch (err) {
			console.warn("Live dictation did not start; recording a file instead:", err);
			session.abort();
			onlivefallback?.();
			return;
		}
		dictation = session;
		liveActive = true;
		// The safety net is no longer needed.
		const recorder = mediaRecorder;
		if (recorder && recorder.state !== "inactive") {
			recorder.ondataavailable = null;
			recorder.onstop = null;
			recorder.stop();
		}
		mediaRecorder = null;
		audioChunks = [];
	}

	/** Mic off, context closed, strip animation stopped. Safe to call twice. */
	async function releaseMicrophone() {
		stopVisualization();
		stopTimer();
		if (mediaStream) {
			mediaStream.getTracks().forEach((track) => track.stop());
			mediaStream = null;
		}
		if (audioContext) {
			const closing = audioContext;
			audioContext = null;
			analyser = null;
			await Promise.resolve(closing.close()).catch(() => {});
		}
	}

	function stopRecording(): Promise<Blob | null> {
		return new Promise((resolve) => {
			stopVisualization();
			stopTimer();

			// Stop all audio tracks
			if (mediaStream) {
				mediaStream.getTracks().forEach((track) => track.stop());
				mediaStream = null;
			}

			// Close audio context
			if (audioContext) {
				audioContext.close();
				audioContext = null;
			}
			analyser = null;

			if (!mediaRecorder || mediaRecorder.state === "inactive") {
				mediaRecorder = null;
				resolve(
					audioChunks.length > 0
						? new Blob(audioChunks, { type: audioChunks[0]?.type || "audio/webm" })
						: null
				);
				return;
			}

			// Wait for final data before resolving
			mediaRecorder.onstop = () => {
				const mimeType = audioChunks[0]?.type || "audio/webm";
				const blob = audioChunks.length > 0 ? new Blob(audioChunks, { type: mimeType }) : null;
				mediaRecorder = null;
				resolve(blob);
			};

			mediaRecorder.stop();
		});
	}

	async function handleCancel() {
		if (dictation) {
			dictation.abort();
			dictation = null;
			liveActive = false;
		}
		await stopRecording();
		oncancel();
	}

	async function handleConfirm() {
		if (dictation) {
			const session = dictation;
			finishing = true;
			stopTimer();
			// The microphone goes off as soon as its last audio is sent, not after the wait.
			const result = await session.stop(() => void releaseMicrophone());
			dictation = null;
			liveActive = false;
			finishing = false;
			await releaseMicrophone();
			onlivestop?.(result);
			return;
		}
		const audioBlob = await stopRecording();
		if (audioBlob && audioBlob.size > MAX_RECORDING_BYTES) {
			onerror(m["chat.voice.too_long"]({ minutes: Math.round(MAX_RECORDING_SECONDS / 60) }));
		} else if (audioBlob && audioBlob.size > 0) {
			onconfirm(audioBlob);
		} else {
			onerror(m["chat.voice.nothing"]());
		}
	}

	onMount(() => {
		startRecording();
	});

	onDestroy(() => {
		dictation?.abort();
		dictation = null;
		// Fire and forget - cleanup happens but we don't wait
		stopRecording();
	});
</script>

<div class="flex h-full w-full items-center justify-between px-3 py-1.5">
	<!-- Cancel button -->
	<button
		type="button"
		class="btn grid size-8 place-items-center rounded-full border bg-surface text-black shadow-sm transition-none hover:bg-hover sm:size-7 dark:border-transparent"
		onclick={handleCancel}
		disabled={finishing}
		aria-label={m["chat.voice.cancel"]()}
	>
		<LucideX class="size-4" />
	</button>

	<!-- Waveform -->
	<div class="flex h-12 flex-1 items-center overflow-hidden pr-1.5 pl-2.5">
		<AudioWaveform {frequencyData} minHeight={4} maxHeight={40} />
	</div>

	<span
		class="mr-2 text-sm text-ink-muted tabular-nums"
		role="timer"
		data-testid="recording-timer"
		aria-label={m["chat.voice.recording_time"]({ time: formatRecordingTime(elapsed) })}
		>{formatRecordingTime(elapsed)}</span
	>

	<!-- Done: stops the recording and turns it into text in the composer. Never sends. -->
	<button
		type="button"
		class="btn grid size-8 place-items-center rounded-full border bg-surface text-black shadow-sm transition-none hover:bg-hover sm:size-7 dark:border-transparent"
		onclick={handleConfirm}
		disabled={finishing}
		aria-label={liveActive ? m["chat.voice.confirm_live"]() : m["chat.voice.confirm"]()}
		title={liveActive ? m["chat.voice.confirm_live"]() : m["chat.voice.confirm"]()}
	>
		{#if finishing}
			<LucideLoaderCircle class="size-4 animate-spin" />
		{:else}
			<LucideCheck class="size-4" />
		{/if}
	</button>

	<!-- Live: the words as they arrive, for screen readers (they are in the message box too). -->
	{#if liveActive || finishing}
		<span
			class="sr-only"
			role="status"
			aria-live="polite"
			aria-label={m["chat.voice.live_region"]()}
			data-testid="live-dictation-text">{finishing ? m["chat.voice.finishing"]() : liveText}</span
		>
	{/if}
</div>
