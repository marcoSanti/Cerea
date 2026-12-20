/**
 * Where code runs, as the client knows it: the deployment's `CHAT_CODE_EXECUTION`
 * (layout data `codeExecution`). Everything browser-specific on the client (the
 * sandbox session, auto-running fences, the pause/resume of a parked run, the
 * wake lock, the "keep the page open" hint) asks here, so a backend that runs
 * code elsewhere switches them all off in one place.
 */
export type ClientExecutionBackend = "browser" | "off";

let backend = $state<ClientExecutionBackend>("browser");

/** Set from the layout data before anything renders. Unknown values read as the default. */
export function setClientExecutionBackend(value: unknown): void {
	backend = value === "off" ? "off" : "browser";
}

export function clientExecutionBackend(): ClientExecutionBackend {
	return backend;
}

let fencesRun = $state(true);

/**
 * Set from the layout data (`codeFencesRun`): whether Python code blocks in chat messages run in
 * this browser. The server derives it (`chatFencesRun`): only where the browser is the backend and
 * `execute_code` is not offered. Absent reads as true, the behaviour before the flag existed.
 */
export function setClientCodeFencesRun(value: unknown): void {
	fencesRun = value !== false;
}

/**
 * Whether Python fences in chat messages run here (auto-run, Run button). False wherever the
 * `execute_code` tool is offered, and wherever the browser is not the backend.
 */
export function codeFencesRunEnabled(): boolean {
	return backend === "browser" && fencesRun;
}

/** Whether code runs in this browser: the one switch for browser-side execution. */
export function browserExecutionEnabled(): boolean {
	return backend === "browser";
}
