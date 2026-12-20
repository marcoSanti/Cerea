import { error, type RequestHandler } from "@sveltejs/kit";
import { ObjectId } from "mongodb";
import { superjsonResponse } from "#lib/server/api/utils/superjsonResponse.ts";
import { requireAuth } from "#lib/server/api/utils/requireAuth.ts";
import { getTask, parseTaskId } from "#lib/server/backgroundTasks/store.ts";
import { toDetail } from "#lib/server/backgroundTasks/view.ts";

/** One background task of the caller's own chat, with its thread as readable lines. */
export const GET: RequestHandler = async ({ locals, params }) => {
	requireAuth(locals);
	const userId = locals.user?._id;
	if (!userId) error(401, "Not logged in");
	const taskId = parseTaskId(params.taskId);
	if (!taskId || !ObjectId.isValid(params.id ?? "")) error(404, "Task not found");
	const task = await getTask(userId, taskId);
	if (!task || !task.conversationId.equals(new ObjectId(params.id))) error(404, "Task not found");
	return superjsonResponse({ task: toDetail(task) });
};
