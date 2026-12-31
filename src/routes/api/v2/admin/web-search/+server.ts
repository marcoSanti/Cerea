/**
 * What web search runs on for the administrator asking, for Administration → Web.
 * Read only: each billing group's backend is chosen in the gateway.
 */

import { json, type RequestHandler } from "@sveltejs/kit";

import { requireAdmin } from "#lib/server/admin.ts";
import { resolveWebSearchFor } from "#lib/server/webSearch/config.ts";

export const GET: RequestHandler = async ({ locals }) => {
	await requireAdmin(locals);
	const { defaultBackend, available } = await resolveWebSearchFor(locals.token);
	return json({ backend: defaultBackend, available });
};
