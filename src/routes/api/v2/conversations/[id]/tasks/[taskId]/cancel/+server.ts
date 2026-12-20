import { error, type RequestHandler } from "@sveltejs/kit";
import { ObjectId } from "mongodb";
import { superjsonResponse } from "#lib/server/api/utils/superjsonResponse.ts";
import { requireAuth } from "#lib/server/api/utils/requireAuth.ts";
import { cancelTask, getTask, parseTaskId, toView } from "#lib/server/backgroundTasks/store.ts";
import { abortRun } from "#lib/server/backgroundTasks/runner.ts";

/**
 * Stop a background task of the caller's own chat. A run on another instance notices on its next
 * heartbeat. A task that is already over is left as it is (200, its state).
 */
export const POST: RequestHandler = async ({ locals, params }) => {
	requireAuth(locals);
	const userId = locals.user?._id;
	if (!userId) error(401, "Not logged in");
	const taskId = parseTaskId(params.taskId);
	if (!taskId || !ObjectId.isValid(params.id ?? "")) error(404, "Task not found");
	const task = await getTask(userId, taskId);
	if (!task || !task.conversationId.equals(new ObjectId(params.id))) error(404, "Task not found");
	const cancelled = await cancelTask(userId, taskId);
	if (cancelled) abortRun(taskId.toString());
	return superjsonResponse({ task: toView(cancelled ?? task) });
};
