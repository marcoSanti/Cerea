/**
 * Which of an engine's modes are worth offering beside the permission step (Plan / Ask / Auto /
 * Allow). Only opencode has custom agents. On the other engines a mode is the engine's own
 * permission setting, which the step already drives, so it is offered only to leave a mode that
 * is not the usual one.
 */
import { engineKey } from "#lib/utils/engineLabel.ts";
import type { CodeProviderMode } from "#lib/types/CodeAgent.ts";

/** Whether `provider` has custom agents. An unknown (absent) one is treated as opencode. */
export function hasCustomAgents(provider: string | null | undefined): boolean {
	return !provider || engineKey(provider) === "opencode";
}

/** The modes the permission step drives: Plan runs `plan`, the other steps run `build`. */
export function isStepMode(modeId: string): boolean {
	return modeId === "plan" || modeId === "build";
}

/** The mode a session of another engine normally sits in. */
export function usualMode(provider: string): string {
	const engine = engineKey(provider);
	// "default" is Claude Code's.
	return engine === "vibe" ? "ask" : engine === "goose" ? "approve" : "default";
}

/**
 * Whether a session of an engine without custom agents sits in a mode to be able to leave.
 * `plan` and `build` are what the permission step drives, unless the engine lists a plan mode of
 * its own (Claude Code), which only the mode switch leaves.
 */
export function inUnusualMode(
	provider: string,
	modeId: string | null | undefined,
	modes: CodeProviderMode[]
): boolean {
	if (!modeId || modeId === "build" || modeId === usualMode(provider)) return false;
	return modeId !== "plan" || modes.some((mode) => mode.id === "plan");
}
