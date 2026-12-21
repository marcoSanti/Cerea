/**
 * The shapes of the path parameters the code panel's routes accept, as SvelteKit param matchers
 * (`src/params/`). A value that does not match makes the route not match at all, so the request
 * falls through to the catch-all and is refused as an unknown path, exactly as the allowlist
 * regular expressions did before the routes were split.
 *
 * The matcher sees the decoded value, like the rest parameter the catch-all used to read.
 */

/** The ids a workspace, session, terminal, request or approval may carry. */
export const CODE_ID = "[A-Za-z0-9_.:~-]+";

const CODE_ID_RE = new RegExp(`^${CODE_ID}$`);
const SHA256_RE = /^[0-9a-f]{64}$/;

export function codeId(value: string): boolean {
	return CODE_ID_RE.test(value);
}

export function sha256Hex(value: string): boolean {
	return SHA256_RE.test(value);
}
