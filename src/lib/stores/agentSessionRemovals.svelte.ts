/**
 * Sessions this browser archived or deleted from the chat's "Agent sessions"
 * section (the same /code operations). The chat's earlier session cards read
 * it to say "Archived" or "Deleted" ("gone": the computer confirmed it is no longer there, removed elsewhere); memory only, like the machine tree: after
 * a reload a card can only know the session is no longer on the computer.
 */
export type AgentSessionRemoval = "archived" | "deleted" | "gone";

export const agentSessionRemovals = $state<Record<string, AgentSessionRemoval>>({});

export const removalKey = (deviceId: string, sessionId: string) => `${deviceId}:${sessionId}`;

export function markAgentSessionRemoved(
	deviceId: string,
	sessionId: string,
	kind: AgentSessionRemoval
): void {
	agentSessionRemovals[removalKey(deviceId, sessionId)] = kind;
}
