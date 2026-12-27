import type { CodeDeviceView } from "#lib/codeApi.ts";
import type { DeviceSubtree } from "#lib/stores/codeTreeCache.svelte.ts";
import { hasBackgroundWork } from "#lib/utils/sessionWork.ts";

/** What a session card or pane row says about a session's live state. */
export type AgentSessionState =
	"checking" | "offline" | "missing" | "needs-you" | "working" | "error" | "idle";

/**
 * The computer has confirmed this session is gone: it is online, its session
 * list was read successfully at or after `since` (the moment the viewer began
 * asking, so a list read before the session was created cannot condemn it), and
 * the session is in none of it. /code lists only live sessions (an archived one
 * leaves the list the same way a deleted one does), so absence is the whole
 * signal. An offline or unread computer, or a list that is not whole, confirms nothing.
 */
export function agentSessionGone(
	device: CodeDeviceView | undefined,
	tree: DeviceSubtree | undefined,
	fetchedAt: number | undefined,
	sessionId: string,
	since: number
): boolean {
	if (!device?.online || !tree || tree.off || tree.partial) return false;
	if (fetchedAt === undefined || fetchedAt < since) return false;
	return !tree.agents.some((a) => a.id === sessionId);
}

/**
 * Whether a session is done for now: its turn is over, with nothing running or waiting under it. An
 * offline computer keeps the answer of its last read, so its finished sessions do not come back
 * into view each time it sleeps; one never read says nothing, and neither does a removed one.
 */
export function agentSessionFinished(
	device: CodeDeviceView | undefined,
	tree: DeviceSubtree | undefined,
	sessionId: string
): boolean {
	if (!device || !tree) return false;
	return (
		agentSessionState({ ...device, online: true }, { ...tree, off: false }, sessionId, false) ===
		"idle"
	);
}

/**
 * The one place a session's state is read from the /code data the client keeps
 * (the machine list and the machine's session tree): the chat card and the
 * side pane's row agree because both call this.
 */
export function agentSessionState(
	device: CodeDeviceView | undefined,
	tree: DeviceSubtree | undefined,
	sessionId: string,
	deviceListLoading: boolean
): AgentSessionState {
	if (!device) return deviceListLoading ? "checking" : "offline";
	if (!device.online || tree?.off) return "offline";
	if (!tree) return "checking";
	const session = tree.agents.find((a) => a.id === sessionId);
	if (!session) return "missing";
	if (session.state === "waiting-permission") return "needs-you";
	if (session.state === "running") return "working";
	if ((session.childSummary?.waiting ?? 0) > 0) return "needs-you";
	if (hasBackgroundWork(session)) return "working";
	if (session.state === "error") return "error";
	return "idle";
}
