/** A task's thread as the side view reads it: short readable lines, never raw tool output. */

import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { describeCall } from "#lib/server/textGeneration/builtinTools/delegateTool.ts";
import type {
	BackgroundTask,
	BackgroundTaskDetail,
	BackgroundTaskThreadEntry,
} from "#lib/types/BackgroundTask.ts";
import { toView } from "./store";

const TEXT_MAX = 6_000;
const MAX_ENTRIES = 200;

const clip = (text: string, max = TEXT_MAX) =>
	text.length > max ? `${text.slice(0, max)}…` : text;

export function threadEntries(thread: ChatCompletionMessageParam[]): BackgroundTaskThreadEntry[] {
	const out: BackgroundTaskThreadEntry[] = [];
	for (const message of thread) {
		const text = typeof message.content === "string" ? message.content.trim() : "";
		if (message.role === "user" && text) out.push({ kind: "user", text: clip(text) });
		else if (message.role === "assistant") {
			if (text)
				out.push({ kind: message.tool_calls?.length ? "step" : "assistant", text: clip(text) });
			for (const call of message.tool_calls ?? []) {
				if (call.type !== "function") continue;
				out.push({
					kind: "step",
					text: describeCall(call.function.name, call.function.arguments).label,
				});
			}
		}
	}
	return out.slice(-MAX_ENTRIES);
}

export function toDetail(task: BackgroundTask): BackgroundTaskDetail {
	return {
		...toView(task),
		thread: threadEntries(task.thread ?? []),
		...(task.result ? { result: clip(task.result, 20_000) } : {}),
		...(task.error ? { error: task.error } : {}),
	};
}
