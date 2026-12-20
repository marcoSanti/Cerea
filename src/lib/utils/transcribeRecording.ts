/**
 * What a dictation recording becomes: one call to Cerea's `/api/transcribe`
 * (which sends it through the gateway as the user), and the text added to a
 * draft. Shared by the chat window and the agent composer so both record the
 * same way.
 */
import { base } from "#lib/utils/base.ts";
import { composeDictation, dictationAnchor, type DictationAnchor } from "#lib/utils/dictation.ts";

/** The transcript of one recording; throws with the server's message when it fails. */
export async function transcribeRecording(audio: Blob): Promise<string> {
	const response = await fetch(`${base}/api/transcribe`, {
		method: "POST",
		headers: { "Content-Type": audio.type },
		body: audio,
	});
	if (!response.ok) throw new Error(await response.text());
	const { text } = (await response.json()) as { text?: string };
	return (text ?? "").trim();
}

/** The draft with the transcript added after what is already there. */
export function appendTranscript(draft: string, text: string): string {
	return draft.trim() ? `${draft.trim()} ${text}` : text;
}

/** Where in the draft a recording will land: the caret when it started (null: the end). */
export function recordingAnchor(
	draft: string,
	caret: { start: number; end: number } | null
): DictationAnchor {
	return caret
		? dictationAnchor(draft, caret.start, caret.end)
		: dictationAnchor(draft, draft.length, draft.length);
}

/**
 * The draft with the transcript at the caret the recording started from, and the new
 * caret. If the person typed meanwhile (the draft no longer matches the anchor) the text
 * is added after what is there instead: what they typed is always kept.
 */
export function insertTranscript(
	draft: string,
	anchor: DictationAnchor,
	text: string
): { value: string; caret: number } {
	if (draft === anchor.before + anchor.after) return composeDictation(anchor, text);
	const value = appendTranscript(draft, text);
	return { value, caret: value.length };
}
