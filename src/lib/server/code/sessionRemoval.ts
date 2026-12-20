import { OpError } from "#lib/types/machineProtocol.ts";

/**
 * Archiving or deleting a coding-agent session that is no longer on the computer
 * (removed from /code, from another browser, or by the agent itself) is the state
 * the user asked for, not a failure. The machine answers it as `not_found`, or, from
 * an agent that passes the backend's refusal on, as a `backend` error carrying
 * opencode's `SessionNotFoundError` / a 404.
 */
export function isSessionAlreadyGone(err: unknown): boolean {
	if (!(err instanceof OpError)) return false;
	if (err.code === "not_found") return true;
	return /SessionNotFoundError|\bstatus 404\b/.test(err.message);
}

/**
 * A backend refusal as a sentence a user can read: the raw
 * `opencode DELETE /api/session/ses_x: status 500: {"_tag":...}` carries paths and JSON.
 * Keeps a human `message` from the body when there is one; otherwise says it plainly.
 */
export function readableBackendMessage(message: string): string {
	const m = /^opencode \w+ \S+: status (\d+): ?(.*)$/s.exec(message);
	if (!m) return message;
	try {
		const body = JSON.parse(m[2]) as { message?: unknown };
		if (typeof body.message === "string" && body.message.trim()) return body.message.trim();
	} catch {
		/* not JSON */
	}
	return `The computer could not do that (status ${m[1]}). Try again.`;
}
