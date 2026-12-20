/** Start one of the signed-in user's cloud environments (ADR 0130). */
import { json, type RequestHandler } from "@sveltejs/kit";
import { cloudErrorResponse, cloudUserEnabled } from "#lib/server/code/cloud/http.ts";
import { startFor } from "#lib/server/code/cloud/environments.ts";

export const POST: RequestHandler = async ({ locals, params }) => {
	try {
		const userId = await cloudUserEnabled(locals);
		return json({ environment: await startFor(userId, params.id ?? "") });
	} catch (err) {
		return cloudErrorResponse(err);
	}
};
