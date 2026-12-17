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

/** The one rule for scripts, in the system prompt and on browser_evaluate (see `runMcpFlow.ts`). */
export const SCRIPT_HINT =
	"Use it only to read or compute from the page. Act on the page through clicks, typing, selects and uploads (the actions the user approves), never through a script.";

/** The description to show for one tool of a server: unchanged unless it is a file or script tool of the managed server. */
export function withPlaywrightHint(
	server: { name: string; url: string },
	tool: string,
	description: string | undefined
): string | undefined {
	if (!isPlaywrightConfig(server)) return description;
	let hint: string;
	if (tool === "browser_file_upload" || tool === "browser_drop") hint = FILE_HINT;
	else if (tool === "browser_evaluate") hint = SCRIPT_HINT;
	else return description;
	if (description?.includes(hint)) return description;
	return description ? `${description.trimEnd()} ${hint}` : hint;
}
