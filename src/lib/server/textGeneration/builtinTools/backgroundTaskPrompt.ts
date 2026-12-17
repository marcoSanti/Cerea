/**
 * The wording the chat shows the model about background tasks (ADR 0143) and the sub-agent tools
 * beside them, kept apart from the tools' code so the routing eval (`scripts/routing-eval.ts`) can
 * send the same text without loading the server. Imports nothing.
 */

export const TASK_START_DESCRIPTION =
	"Start a background task: a sub-agent that works on its own on the server, in a fresh context, " +
	"and keeps working after this turn ends, even if the user closes the tab. It returns at once with a task id. " +
	"When it finishes, fails or needs the user you are woken with the result. It cannot see this conversation: put everything it needs in `task`. " +
	"Use it for long work: research across many sources, reading many documents, anything that would take the user minutes of waiting. " +
	"Do not use it for a quick lookup you can finish in this turn (use web_search, or delegate).";

export const TASK_SEND_DESCRIPTION =
	"Send a message to a background task of this conversation and continue it, with everything it did before: " +
	"a follow-up question, a correction, or the next step. It works on a task that is working (the message is taken at its next step), " +
	"and on one that is done, failed, cancelled, interrupted or waiting for the user (it starts a new run on the same thread, with fresh step, token and time budgets). " +
	"Prefer it to starting a new task when the work builds on what the task already found.";

export const TASK_READ_DESCRIPTION =
	"Read a background task of this conversation: its state, its progress while it works, and its result when it is done.";

export const TASKS_DESCRIPTION =
	"List the background tasks of this conversation with their states.";

export const TASK_CANCEL_DESCRIPTION =
	"Stop a background task of this conversation that is working, waiting for the user or interrupted. What it found so far stays readable.";

/** Said once, with the tools (the `preprompt` of `task_start`). */
export const BACKGROUND_TASK_PREPROMPT =
	"BACKGROUND TASKS: for long work (research over many sources, many documents, anything taking minutes) call task_start with a full brief and then carry on, or end your turn and tell the user it is running: you will be woken with the result, and need not wait or poll. " +
	"A quick lookup stays in this turn. When a task ends, read it with task_read; check what it says before relying on it. " +
	"To follow up on a task (a question about what it found, a correction, the next step) use task_send: it continues the same task with its earlier work, which is better than starting a new one. " +
	"Use tasks to see this chat's tasks, and task_cancel to stop one the user no longer wants.";

export const DELEGATE_PREPROMPT =
	"DELEGATION: use delegate for a self-contained sub-task, for comparisons or lookups that can run side by side, or for long reading that would bloat this conversation. " +
	"Write a full brief, since the sub-agent sees nothing else, and put independent sub-tasks in the same step so they run in parallel. " +
	"Do not delegate a quick lookup, work that needs the conversation's context, or a step you must do yourself (code in the browser, a plan, a question for the person). " +
	"Check what comes back before relying on it.";

export const RESEARCH_PREPROMPT =
	"RESEARCH: for a question that needs several searches and sources, call research with a self-contained question instead of searching page by page yourself; it returns a cited answer. " +
	"Use web_search directly for a single quick lookup.";

export const BACKGROUND_ARG_DESCRIPTION =
	"Set true for long work: it runs as a background task (like task_start) instead of making this turn wait, returns at once, and you are woken with the result.";
