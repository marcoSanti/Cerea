/** The chat's background tasks (ADR 0143), as the side pane reads and stops them. */

import superjson from "superjson";
import { base } from "$app/paths";
import type { BackgroundTaskDetail, BackgroundTaskView } from "$lib/types/BackgroundTask";

async function read<T>(response: Response): Promise<T> {
	const text = await response.text();
	if (!response.ok) throw new Error(`status ${response.status}`);
	return superjson.parse<T>(text);
}

const root = (conversationId: string) =>
	`${base}/api/v2/conversations/${encodeURIComponent(conversationId)}/tasks`;

export async function listChatTasks(conversationId: string): Promise<BackgroundTaskView[]> {
	const body = await read<{ tasks?: BackgroundTaskView[] }>(await fetch(root(conversationId)));
	return Array.isArray(body.tasks) ? body.tasks : [];
}

export async function getChatTask(
	conversationId: string,
	taskId: string
): Promise<BackgroundTaskDetail> {
	return (
		await read<{ task: BackgroundTaskDetail }>(
			await fetch(`${root(conversationId)}/${encodeURIComponent(taskId)}`)
		)
	).task;
}

export async function cancelChatTask(
	conversationId: string,
	taskId: string
): Promise<BackgroundTaskView> {
	return (
		await read<{ task: BackgroundTaskView }>(
			await fetch(`${root(conversationId)}/${encodeURIComponent(taskId)}/cancel`, {
				method: "POST",
			})
		)
	).task;
}
