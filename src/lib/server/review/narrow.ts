/**
 * The smaller request for a model that found the usual one too large (ADR 0156). Pure: the caller
 * says how large a request would be.
 */
import type { ReviewContext } from "#lib/types/ChatToolReview.ts";
import { BUDGET, type NarrowBudget } from "./context";

/** The most a narrow request's JSON body may take, in UTF-8 bytes. */
export const NARROW_BODY_BYTES = 10_000;
const PART2_CHARS = 1200;
const MODEL_PROMPTS_CHARS = 400;
/** The least part 1 is given, however little is left. */
const WORDS_MIN = 1500;
const STEP_MIN = 200;

export const bodyBytes = (body: unknown): number =>
	new TextEncoder().encode(JSON.stringify(body)).length;

export interface BodySize {
	/** The main request's body with this context. */
	request: (context: ReviewContext) => number;
	/** The body of the request about one block of older messages. */
	block: (block: string) => number;
}

/**
 * The agent frame's context within `NARROW_BODY_BYTES`: part 2 cut to `PART2_CHARS`, part 1 given
 * what is left, and every block small enough for its own request. `undefined` when it cannot fit.
 */
export function narrowContext(
	build: (budget: NarrowBudget) => ReviewContext | undefined,
	size: BodySize
): ReviewContext | undefined {
	let blockBytes = Math.max(
		0,
		Math.min(BUDGET.olderBlockBytes, NARROW_BODY_BYTES - size.block(""))
	);
	const at = (words: number) =>
		build({
			userWordsChars: words,
			userMessageChars: Math.floor(words / 2),
			olderBlockBytes: blockBytes,
			part2Chars: PART2_CHARS,
			modelPromptsChars: MODEL_PROMPTS_CHARS,
		});
	const least = at(WORDS_MIN);
	if (!least) return undefined;
	let words = Math.max(
		WORDS_MIN,
		NARROW_BODY_BYTES - size.request(least) + (least.userWords?.length ?? 0)
	);
	for (;;) {
		const context = at(words);
		if (!context) return undefined;
		const over = size.request(context) - NARROW_BODY_BYTES;
		const blockOver =
			Math.max(0, ...(context.olderWords ?? []).map((b) => size.block(b))) - NARROW_BODY_BYTES;
		if (over <= 0 && blockOver <= 0) return context;
		if (over > 0) {
			if (words === WORDS_MIN) return undefined;
			words = Math.max(WORDS_MIN, words - Math.max(over, STEP_MIN));
		}
		if (blockOver > 0) blockBytes = Math.max(0, blockBytes - Math.max(blockOver, STEP_MIN));
	}
}

const tail = (text: string, max: number) =>
	text.length > max ? `…${text.slice(-(max - 1))}` : text;

/**
 * The chat's context within the same limit: the run cut short, and of the user's words the newest
 * part that fits, with a line saying older ones are left out. `undefined` when nothing would fit.
 */
export function trimChatContext(
	context: ReviewContext,
	size: (context: ReviewContext) => number
): ReviewContext | undefined {
	const base: ReviewContext = {
		...context,
		agentDid: context.agentDid && tail(context.agentDid, PART2_CHARS),
		modelPrompts: context.modelPrompts && tail(context.modelPrompts, MODEL_PROMPTS_CHARS),
	};
	if (size(base) <= NARROW_BODY_BYTES) return base;
	const words = context.userWords ?? "";
	for (
		let keep = Math.min(words.length, NARROW_BODY_BYTES);
		keep >= STEP_MIN;
		keep = Math.floor(keep * 0.8)
	) {
		let part = words.slice(-keep);
		// Start at a line where there is one.
		const line = part.indexOf("\n");
		if (line >= 0 && line < part.length - 1) part = part.slice(line + 1);
		const trimmed = { ...base, userWords: `[older words left out]\n${part}` };
		if (size(trimmed) <= NARROW_BODY_BYTES) return trimmed;
	}
	return undefined;
}
