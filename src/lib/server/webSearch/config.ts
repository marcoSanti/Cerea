/**
 * The caller's web search as the gateway sees it. Which backend runs is chosen
 * in the gateway, per billing group; nothing is chosen or stored here.
 */
import { createHash } from "node:crypto";

import {
	findSearchBackends,
	type SearchBackend,
} from "#lib/server/textGeneration/builtinTools/gatewaySearchTool.ts";
import { searchDefault, searchState, type SearchDefault, type SearchState } from "./availability";

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; backends: Promise<SearchBackend[] | null> }>();

/** The caller's search backends with their cards (null when the list could not be
 * read), remembered briefly per token so a navigation, a turn and the composer do
 * not each ask the gateway. A failed read is not remembered. */
export function cachedSearchBackends(
	token: string,
	now = Date.now()
): Promise<SearchBackend[] | null> {
	const key = createHash("sha256").update(token).digest("hex");
	const hit = cache.get(key);
	if (hit && now - hit.at < CACHE_MS) return hit.backends;
	const entry = { at: now, backends: findSearchBackends(token) };
	cache.set(key, entry);
	void entry.backends.then((list) => {
		if (list === null && cache.get(key) === entry) cache.delete(key);
	});
	if (cache.size > 500) {
		for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
	}
	return entry.backends;
}

export function clearSearchModelCache(): void {
	cache.clear();
}

/** This caller's search backends, their group's default, and whether search can work. */
export async function resolveWebSearchFor(
	token: string | undefined
): Promise<SearchDefault & { backends: SearchBackend[]; state: SearchState }> {
	const listed = token ? await cachedSearchBackends(token) : null;
	const backends = listed ?? [];
	return { ...searchDefault(backends), backends, state: searchState(listed) };
}
