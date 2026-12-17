/**
 * What Cerea adds to the description of the managed Playwright server's tools as the model sees
 * them (ADR 0144). Playwright's own descriptions say `paths` are absolute paths on the computer;
 * Cerea also takes a file of the conversation there, which the model cannot know otherwise.
 */

/** The name the managed entry goes by in a machine's `mcp.json`. */
export const PLAYWRIGHT_SERVER = "cerea-playwright";

const FILE_HINT =
	'To send a file of this conversation, write {"$file": "<file name>"} in paths in place of a path (a file on the computer must be inside a folder the user shares), and the user is always asked first.';

/** The description to show for one tool of a server: unchanged unless it is a file tool of the managed server. */
export function withPlaywrightHint(
	server: string,
	tool: string,
	description: string | undefined
): string | undefined {
	if (server !== PLAYWRIGHT_SERVER) return description;
	if (tool !== "browser_file_upload" && tool !== "browser_drop") return description;
	if (description?.includes(FILE_HINT)) return description;
	return description ? `${description.trimEnd()} ${FILE_HINT}` : FILE_HINT;
}
