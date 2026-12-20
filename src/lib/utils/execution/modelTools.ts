import { getContext, setContext } from "svelte";
import { settingsModelId } from "#lib/utils/customModelEntries.ts";

/**
 * Whether tool calling is on for a model: the user's per-model switch
 * (`settings.toolsOverrides`, keyed by the base model's id) wins in both
 * directions, else what the model advertises. The same reading the models
 * page and the server's `runMcpFlow` gate use. An unknown model has tools off.
 */
export function modelToolsOn(
	model: { id: string; customBase?: { id: string }; supportsTools?: boolean } | undefined,
	toolsOverrides: Record<string, boolean> | undefined
): boolean {
	if (!model) return false;
	return toolsOverrides?.[settingsModelId(model)] ?? Boolean(model.supportsTools);
}

/** Exported for component tests, which provide the context directly. */
export const CHAT_TOOLS_ON = Symbol("cerea.chatToolsOn");

/**
 * The chat window tells the messages under it whether tool calling is on for
 * the conversation's model, so a message decides whether its Python fences run
 * (they are only shown where `execute_code` is offered) without reading the
 * models list itself. A getter, so a model or settings change is picked up.
 */
export function setChatToolsOn(get: () => boolean): void {
	setContext(CHAT_TOOLS_ON, get);
}

/** Read it where it is used (in a derived or effect). False outside a chat window: no known model, so tools count as off. */
export function getChatToolsOn(): () => boolean {
	return getContext<(() => boolean) | undefined>(CHAT_TOOLS_ON) ?? (() => false);
}
