/**
 * The deployment-wide health of the decision route. Consecutive failures flip it to unavailable
 * ("Auto: approval model unavailable"); while unavailable one ask a minute is let through as a probe and
 * the rest come to the user at once instead of each waiting out a timeout. A success resets it.
 */
const FAIL_LIMIT = 3;
const PROBE_EVERY_MS = 60_000;
let failures = 0;
let lastProbeAt = 0;

export function reviewerDegraded(): boolean {
	return failures >= FAIL_LIMIT;
}
export function noteCallOk(): void {
	failures = 0;
}
export function noteCallFailed(): void {
	failures += 1;
}
/** Whether this ask may call the model: always when healthy, one a minute when not. */
export function mayCall(now: number): boolean {
	if (!reviewerDegraded()) return true;
	if (now - lastProbeAt < PROBE_EVERY_MS) return false;
	lastProbeAt = now;
	return true;
}
/** Models that found the usual request too large: they get the narrow one for an hour. */
const NARROW_FOR_MS = 3_600_000;
const NARROW_MODELS_MAX = 200;
const narrowUntil = new Map<string, number>();

export function noteNarrow(modelId: string, now: number): void {
	narrowUntil.delete(modelId);
	narrowUntil.set(modelId, now + NARROW_FOR_MS);
	const oldest = narrowUntil.keys().next().value;
	if (narrowUntil.size > NARROW_MODELS_MAX && oldest !== undefined) narrowUntil.delete(oldest);
}
export function needsNarrow(modelId: string, now: number): boolean {
	return (narrowUntil.get(modelId) ?? 0) > now;
}
export function _resetHealth(): void {
	narrowUntil.clear();
	failures = 0;
	lastProbeAt = 0;
}
