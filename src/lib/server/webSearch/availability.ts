/**
 * Whether web search can work for a caller, read from the search cards of
 * `/v1/models?include=search`. Which backend runs is the gateway's choice, per
 * billing group: the card of that backend says `default: true`.
 */

/** A card's `search.default`; null when the key is absent (an older gateway). */
export function cardDefault(search: unknown): boolean | null {
	if (!search || typeof search !== "object") return null;
	const value = (search as { default?: unknown }).default;
	return typeof value === "boolean" ? value : null;
}

export interface SearchDefault {
	/** The backend the caller's billing group searches with, when the gateway says. */
	defaultBackend: string | null;
	/**
	 * A search with no backend named can work: the group has a default. An older
	 * gateway does not say, so there any granted backend counts.
	 */
	available: boolean;
}

export function searchDefault(
	backends: { id: string; isDefault: boolean | null }[]
): SearchDefault {
	if (backends.every((backend) => backend.isDefault === null)) {
		return { defaultBackend: null, available: backends.length > 0 };
	}
	const chosen = backends.find((backend) => backend.isDefault === true);
	return { defaultBackend: chosen?.id ?? null, available: Boolean(chosen) };
}

/**
 * What the Web screen and the Services page say: `unknown` when the model list
 * could not be read (`null`), `none` when it holds no search backend for the
 * caller, else on or off for their billing group.
 */
export type SearchState = "on" | "off" | "none" | "unknown";

export function searchState(backends: Parameters<typeof searchDefault>[0] | null): SearchState {
	if (!backends) return "unknown";
	if (backends.length === 0) return "none";
	return searchDefault(backends).available ? "on" : "off";
}
