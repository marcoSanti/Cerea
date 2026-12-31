import type { ObjectId } from "mongodb";
import { getScheduleAccessEndpoint } from "#lib/api/v3/schedules.ts";
import { ApiProblem } from "#lib/server/api/v3/problem.ts";
import { apiMethodNotAllowed, apiRoute } from "#lib/server/api/v3/route.ts";
import { backgroundAccess } from "#lib/server/schedules/manage.ts";

/** As on the web: signed in, whether or not scheduled actions are switched on. */
function userOf(locals: App.Locals): ObjectId {
	if (!locals.user) throw new ApiProblem("unauthenticated", "Sign in to continue.");
	return locals.user._id;
}

export const GET = apiRoute(getScheduleAccessEndpoint, ({ locals }) =>
	backgroundAccess(userOf(locals))
);

export const fallback = apiMethodNotAllowed;
