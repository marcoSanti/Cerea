/**
 * The health of the decision route, for each user and model: one user's failing model or account says
 * nothing about another's. Consecutive failures flip it to unavailable ("Auto: approval model
 * unavailable"); while unavailable one ask a minute is let through as a probe and the rest come to the
 * user at once instead of each waiting out a timeout. A success resets it.
 */
const FAIL_LIMIT = 3;
const PROBE_EVERY_MS = 60_000;
const ROUTES_MAX = 1_000;
const routes = new Map<string, { failures: number; lastProbeAt: number }>();

/** Who is asking, and which model. */
export function routeKey(userId: string, modelId: string): string {
	return JSON.stringify([userId, modelId]);
}

export function reviewerDegraded(key: string): boolean {
	return (routes.get(key)?.failures ?? 0) >= FAIL_LIMIT;
}
export function noteCallOk(key: string): void {
	routes.delete(key);
}
export function noteCallFailed(key: string): void {
	const route = routes.get(key) ?? { failures: 0, lastProbeAt: 0 };
	route.failures += 1;
	// Last used goes last, so the bound drops the longest quiet one.
	routes.delete(key);
	routes.set(key, route);
	const oldest = routes.keys().next().value;
	if (routes.size > ROUTES_MAX && oldest !== undefined) routes.delete(oldest);
}
/** Whether this ask may call the model: always when healthy, one a minute when not. */
export function mayCall(key: string, now: number): boolean {
	const route = routes.get(key);
	if (!route || route.failures < FAIL_LIMIT) return true;
	if (now - route.lastProbeAt < PROBE_EVERY_MS) return false;
	route.lastProbeAt = now;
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
	routes.clear();
}
