import { getContext, setContext } from "svelte";
import { browserExecutionEnabled, deploymentFencesInert } from "./backend.svelte";

/**
 * Whether Python fences on this surface may execute in the browser sandbox.
 *
 * The coding-agent transcript (`AgentView`, and the nested transcript in
 * `SubagentCard`) reuses the chat's message components, whose code blocks
 * otherwise auto-run a closed ```python fence that streamed in — in the
 * browser's Pyodide, through the tab-wide runs store. The quoted fragment of
 * the agent's own edit is not the person's code and must never run there
 * (seen live: a SyntaxError traceback under "Finished with errors"), and the
 * Run button on those blocks is wrong too: it runs in the browser, not on
 * the machine.
 *
 * A context rather than a prop because a block renders several layers down
 * through the markdown renderer, which has no business knowing about views.
 * Set once by the agent surfaces; absent everywhere else, where chat keeps
 * executing exactly as before.
 */
export const CODE_EXECUTION_DISABLED = Symbol("cerea.codeExecutionDisabled");

/** Mark this subtree as a no-execution surface (the agent transcript). */
export function setCodeExecutionDisabled(): void {
	setContext(CODE_EXECUTION_DISABLED, true);
}

/**
 * True under a provider above (the agent transcript), and everywhere when the
 * deployment's execution backend does not run code in this browser.
 */
export function isCodeExecutionDisabled(): boolean {
	return (
		getContext<boolean | undefined>(CODE_EXECUTION_DISABLED) === true || !browserExecutionEnabled()
	);
}

/**
 * Whether Python fences in a chat message are only shown because `execute_code` is offered:
 * the deployment says so (`codeFencesRun` is false) AND tool calling is on for the message's
 * model (`toolsOn`). A model with tools off never sees the tool, so its fences keep running.
 * Distinct from `isCodeExecutionDisabled` (agent transcript, backend off), which also
 * stops the block keeping the files past runs produced.
 */
export function areCodeFencesInertByTool(toolsOn: boolean): boolean {
	return deploymentFencesInert() && toolsOn;
}
