import type { CodeDeviceView } from "$lib/codeApi";
import type { DeviceSubtree } from "$lib/stores/codeTreeCache.svelte";

/** What a session card or pane row says about a session's live state. */
export type AgentSessionState =
	"checking" | "offline" | "missing" | "needs-you" | "working" | "error" | "idle";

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
	if (session.state === "error") return "error";
	return "idle";
}
