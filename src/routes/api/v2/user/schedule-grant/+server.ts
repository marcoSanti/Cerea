import type { RequestHandler } from "@sveltejs/kit";
import { error } from "@sveltejs/kit";
import { superjsonResponse } from "#lib/server/api/utils/superjsonResponse.ts";
import { requireAuth } from "#lib/server/api/utils/requireAuth.ts";
import { backgroundAccess } from "#lib/server/schedules/manage.ts";

/** Whether the person has given scheduled chats background access, and what depends on it. */
export const GET: RequestHandler = async ({ locals }) => {
	requireAuth(locals);
	if (!locals.user) error(401, "Login required");
	return superjsonResponse(await backgroundAccess(locals.user._id));
};
