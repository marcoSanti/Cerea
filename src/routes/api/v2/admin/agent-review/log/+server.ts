/** The reviewer's log across all machines (administrator only), newest first, keyset paging. */
import type { RequestHandler } from "@sveltejs/kit";
import { requireAdmin } from "#lib/server/admin.ts";
import { reviewLogResponse } from "#lib/server/reviewLogApi.ts";

export const GET: RequestHandler = async ({ locals, url }) => {
	await requireAdmin(locals);
	return reviewLogResponse(url);
};
