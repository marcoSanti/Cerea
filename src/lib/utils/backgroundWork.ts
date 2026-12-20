import type { BackgroundTaskState } from "#lib/types/BackgroundTask.ts";

/** The words and tone a state has in the panel; the labels are messages. */
export type BackgroundTone = "good" | "busy" | "bad" | "warn" | "neutral";

export const TASK_STATE_TONE: Record<BackgroundTaskState, BackgroundTone> = {
	running: "busy",
	needs_user: "warn",
	done: "good",
	failed: "bad",
	cancelled: "neutral",
	interrupted: "warn",
};

/** Whether a task is still going: the panel keeps looking while one is. */
export const taskIsLive = (state: BackgroundTaskState): boolean => state === "running";

/** Whether the user can start it again: everything that is not already working. */
export const taskCanResume = (state: BackgroundTaskState): boolean => state !== "running";

/** Whether Cancel makes sense: it is working, waiting for the user, or interrupted. */
export const taskCanCancel = (state: BackgroundTaskState): boolean =>
	state === "running" || state === "needs_user" || state === "interrupted";
