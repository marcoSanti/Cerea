/**
 * The Resources page had eight tabs; Custom models became the "Your custom models" section of
 * Models. The old address keeps working: `workspaceRedirect` maps it to its new home, and the
 * page's server load redirects there. Local connectors (`?tab=local`) was a section of Connectors
 * for a while (`?tab=mcp#on-your-machines`, mapped in the browser) and is a screen of its own.
 */
export const ON_YOUR_MACHINES_ID = "on-your-machines";
export const CUSTOM_MODELS_ID = "custom-models";

/**
 * Where an old workspace address now lives, as a path-and-query (and hash) to put
 * after `/resources`, or null when the address is current. Other query parameters
 * ride along; a custom model's `id` becomes `custom` (the Models tab's own `id`
 * opens a catalogue model).
 */
export function workspaceRedirect(url: URL): string | null {
	if (url.searchParams.get("tab") !== "custom") return null;
	const params = new URLSearchParams(url.searchParams);
	params.set("tab", "models");
	const id = params.get("id");
	params.delete("id");
	if (id) params.set("custom", id);
	return `?${params}#${CUSTOM_MODELS_ID}`;
}

/**
 * The page was called "Workspace" and lived at `/workspace`; it is now
 * "Resources" at `/resources`. Where an old `/workspace` address lives now: the
 * same sub-path and query under `/resources`, with the old tab address `?tab=custom`
 * sent straight to its section so the bookmark arrives in one hop.
 * `rest` is whatever followed `/workspace/`, "" for the bare page. (A URL's hash
 * never reaches the server, so the browser keeps it across the redirect.)
 */
export function legacyWorkspaceTarget(url: URL, rest: string, base = ""): string {
	const path = rest ? `/${rest.replace(/^\/+/, "")}` : "";
	return `${base}/resources${path}${workspaceRedirect(url) ?? url.search}`;
}
