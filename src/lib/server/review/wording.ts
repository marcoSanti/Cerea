/** The words on cards, in pushes and in the log (ADR 0107): one place, so they never drift. */

const pct = (p: number) => Math.round(p * 100);

export const allowedNote = () => "Auto-allowed by the approval model";
export const readOnlyNote = () => "Auto-allowed: read-only";
export const secretRulesNote = (why: string) => `Auto-allowed by the secret rules: ${why}`;
export const relayRuleNote = () => "Auto-allowed by your permissions for this session";
export const belowNote = (p: number, threshold: number) =>
	`The approval model wasn't sure enough (${pct(p)}%; it allows at ${pct(threshold)}%)`;
export const ruleNote = (reason: string) => `This kind of request always comes to you: ${reason}`;
export const unavailableNote = () => "The approval model couldn't be reached, so this comes to you";
export const busyNote = () => "Too many actions at once, so this one comes to you";
export const machineRefusedNote = () => "This computer leaves this one for you to answer";
export const refusedNote = () => "The approval model declined to judge this, so it comes to you";
export const newWordsNote = () =>
	"You may have written something while the approval model judged, so this comes to you";
export const olderLimitNote = () =>
	"An earlier message of yours may rule this out, so this comes to you";
export const cappedNote = () =>
	"The approval model has reached its hourly limit for this machine, so this comes to you";
export const noAccessNote = () =>
	"The approval model needs your background access, which is missing, so this comes to you";

/** The note a card shows for one ask, kept until the process restarts (bounded). */
export interface ReviewNote {
	text: string;
	/** True when the reviewer allowed it; false when it was sent to the user. */
	allowed: boolean;
}
const notes = new Map<string, ReviewNote>();
const MAX_NOTES = 2000;

const listeners = new Set<(requestId: string, note: ReviewNote) => void>();

/** Called whenever a note is set: a card already on screen learns why the ask came to the user. */
export function onReviewNote(fn: (requestId: string, note: ReviewNote) => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

export function setReviewNote(requestId: string, note: ReviewNote): void {
	notes.delete(requestId);
	notes.set(requestId, note);
	for (const fn of listeners) {
		try {
			fn(requestId, note);
		} catch {
			// a listener must never break the review
		}
	}
	if (notes.size > MAX_NOTES) {
		for (const k of notes.keys()) {
			if (notes.size <= MAX_NOTES / 2) break;
			notes.delete(k);
		}
	}
}
export function clearReviewNote(requestId: string): void {
	notes.delete(requestId);
}
export function reviewNoteFor(requestId: string): ReviewNote | undefined {
	return notes.get(requestId);
}

/**
 * Asks held while the reviewer decides. A held ask is not shown to the user: the transcript carries
 * a quiet "checking" line instead of the card, and the Needs-you inbox, its badge and the push do
 * not count it. It is released the moment the user is to decide (the reviewer escalated, the
 * watchdog fired, the review failed or was not ours to do), and also when the reviewer allowed it
 * (the machine's reply then settles the line). Bounded like the notes.
 */
const holds = new Map<string, string[]>();
const releaseListeners = new Set<(requestId: string) => void>();

export function holdAsk(
	requestId: string,
	sessionIds: Array<string | null | undefined> = []
): void {
	holds.delete(requestId);
	holds.set(
		requestId,
		sessionIds.filter((id): id is string => !!id)
	);
	if (holds.size > MAX_NOTES) {
		// An evicted hold is released, not forgotten: open streams then show the card.
		for (const k of [...holds.keys()]) {
			if (holds.size <= MAX_NOTES / 2) break;
			releaseAsk(k);
		}
	}
}
/** How many held asks belong to this session (or hang under it as a subagent's). */
export function heldCountFor(sessionId: string): number {
	let n = 0;
	for (const ids of holds.values()) if (ids.includes(sessionId)) n += 1;
	return n;
}
/** The machine's pending-permission count less what the reviewer is still deciding: only the rest is the user's. */
export function visiblePendingPermissions(session: {
	id: string;
	pendingPermissions: number;
}): number {
	return Math.max(0, session.pendingPermissions - heldCountFor(session.id));
}
export function isAskHeld(requestId: string): boolean {
	return holds.has(requestId);
}
export function releaseAsk(requestId: string): void {
	if (!holds.delete(requestId)) return;
	for (const fn of releaseListeners) {
		try {
			fn(requestId);
		} catch {
			// a listener must never break the review
		}
	}
}
/** Called when a held ask is released: a card on screen learns it is now the user's to answer. */
export function onAskReleased(fn: (requestId: string) => void): () => void {
	releaseListeners.add(fn);
	return () => releaseListeners.delete(fn);
}
