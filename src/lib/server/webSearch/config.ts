/**
 * The caller's web search as the gateway sees it. Which backend runs is chosen
 * in the gateway, per billing group; nothing is chosen or stored here.
 */
import { createHash } from "node:crypto";

import {
	findSearchBackends,
	type SearchBackend,
} from "#lib/server/textGeneration/builtinTools/gatewaySearchTool.ts";
import { searchDefault, type SearchDefault } from "./availability";

const CACHE_MS = 30_000;
const granted = new Map<string, { at: number; backends: Promise<SearchBackend[]> }>();

/** The caller's granted search backends with their cards, remembered briefly
 * per token so a navigation, a turn and the composer do not each ask the gateway. */
export function cachedSearchBackends(token: string, now = Date.now()): Promise<SearchBackend[]> {
	const key = createHash("sha256").update(token).digest("hex");
	const hit = granted.get(key);
	if (hit && now - hit.at < CACHE_MS) return hit.backends;
	const backends = findSearchBackends(token);
	granted.set(key, { at: now, backends });
	if (granted.size > 500) {
		for (const [k, v] of granted) if (now - v.at >= CACHE_MS) granted.delete(k);
	}
	return backends;
}

export async function cachedSearchModelIds(token: string, now = Date.now()): Promise<string[]> {
	return (await cachedSearchBackends(token, now)).map((backend) => backend.id);
}

export function clearSearchModelCache(): void {
	granted.clear();
}

/** This caller's search backends, their group's default, and whether search can work. */
export async function resolveWebSearchFor(
	token: string | undefined
): Promise<SearchDefault & { backends: SearchBackend[] }> {
	const backends = token ? await cachedSearchBackends(token) : [];
	return { ...searchDefault(backends), backends };
}
