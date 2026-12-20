import {
	MessageToolUpdateType,
	MessageUpdateType,
	type MessageToolCallUpdate,
	type MessageUpdate,
} from "#lib/types/MessageUpdate.ts";

/**
 * Tool calls a code run made through its `tools` module (ADR 0141). Their Call update names the
 * `execute_code` call that made them (`parentUuid`); their Result and Error updates carry only the
 * call's own uuid, so the set of uuids is what tells every frame of a nested call apart.
 */
export function nestedToolUuids(updates: readonly MessageUpdate[]): Set<string> {
	const nested = new Set<string>();
	for (const u of updates) {
		if (
			u.type === MessageUpdateType.Tool &&
			u.subtype === MessageToolUpdateType.Call &&
			(u as MessageToolCallUpdate).parentUuid
		) {
			nested.add(u.uuid);
		}
	}
	return nested;
}

/**
 * The updates without the frames of nested calls: what a replay to the model, a round count or a
 * "used N tools" tally reads, because the model made one call (`execute_code`) and the run's own
 * calls are not tool calls it issued.
 */
export function withoutNestedToolUpdates(updates: readonly MessageUpdate[]): MessageUpdate[] {
	const nested = nestedToolUuids(updates);
	if (nested.size === 0) return [...updates];
	return updates.filter((u) => !(u.type === MessageUpdateType.Tool && nested.has(u.uuid)));
}
