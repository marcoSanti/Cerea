/**
 * What Cerea adds to the description of the managed Playwright server's tools as the model sees
 * them (ADR 0144). Playwright's own descriptions say `paths` are absolute paths on the computer;
 * Cerea also takes a file of the conversation there, which the model cannot know otherwise.
 */

/** The name the managed entry goes by in a machine's `mcp.json`. */
export const PLAYWRIGHT_SERVER = "cerea-playwright";

/**
 * Whether a server config is the managed Playwright server. A local connector goes by its display
 * name ("Browser · on <machine>", `localDisplayName`), never by the name `mcp.json` gives it, so
 * the machine address (`machine://<device>/cerea-playwright?user=...`) is what identifies it.
 */
export function isPlaywrightConfig(cfg: { name: string; url: string }): boolean {
	if (cfg.name === PLAYWRIGHT_SERVER) return true;
	const m = /^machine:\/\/[^/]+\/([^/?#]+)/i.exec(cfg.url);
	return m !== null && m[1] === PLAYWRIGHT_SERVER;
}

const FILE_HINT =
	'To send a file of this conversation, write {"$file": "<file name>"} in paths in place of a path (a file on the computer must be inside a folder the user shares), and the user is always asked first.';

/** The description to show for one tool of a server: unchanged unless it is a file tool of the managed server. */
export function withPlaywrightHint(
	server: { name: string; url: string },
	tool: string,
	description: string | undefined
): string | undefined {
	if (!isPlaywrightConfig(server)) return description;
	if (tool !== "browser_file_upload" && tool !== "browser_drop") return description;
	if (description?.includes(FILE_HINT)) return description;
	return description ? `${description.trimEnd()} ${FILE_HINT}` : FILE_HINT;
}
