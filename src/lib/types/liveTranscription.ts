/**
 * Live dictation (ADR 0146): the browser streams microphone audio to Cerea's own
 * WebSocket, which relays it to the gateway's `/v1/realtime?intent=transcription`
 * as the signed-in user. The wire is the OpenAI Realtime transcription contract.
 * Shared by the server proxy and the composer.
 */

/** The browser-facing socket, under the app's base path. */
export const LIVE_TRANSCRIBE_PATH = "/api/transcribe/live";

/** The model feature the gateway lists for a model whose upstream has a native live mode. */
export const LIVE_TRANSCRIPTION_FEATURE = "realtime_transcription";

/** pcm16, mono, little endian, at the rate the OpenAI Realtime contract uses. */
export const LIVE_SAMPLE_RATE = 24_000;
export const LIVE_BYTES_PER_SECOND = LIVE_SAMPLE_RATE * 2;

/** One browser frame: a JSON event, with the audio as base64. About a second of audio at most. */
export const LIVE_MAX_FRAME_BYTES = 64 * 1024;

/** The session ends here, a little past the gateway's own 30 minute cap. */
export const LIVE_MAX_SESSION_MS = 31 * 60 * 1000;

/** After Stop: how long to wait for the final transcript before keeping what there is. */
export const LIVE_FINAL_TIMEOUT_MS = 8_000;

/** Client events the proxy forwards; anything else is dropped. */
export const LIVE_CLIENT_EVENTS = [
	"input_audio_buffer.append",
	"input_audio_buffer.commit",
	"input_audio_buffer.clear",
	// Pystino extension: end now and have the cost reported before the close.
	"pystino.session.end",
] as const;

export const LIVE_DELTA_EVENT = "conversation.item.input_audio_transcription.delta";
export const LIVE_COMPLETED_EVENT = "conversation.item.input_audio_transcription.completed";
export const LIVE_FAILED_EVENT = "conversation.item.input_audio_transcription.failed";
