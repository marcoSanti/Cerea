import type { RequestHandler } from "@sveltejs/kit";
import { superjsonResponse } from "#lib/server/api/utils/superjsonResponse.ts";
import { serializeModelDetail } from "#lib/server/api/utils/serializeModel.ts";
import { resolveModel } from "#lib/server/api/utils/resolveModel.ts";

export const GET: RequestHandler = async ({ params }) => {
	const model = await resolveModel(params.namespace ?? "", params.model ?? "");
	// Serialize an explicit field list — the raw model object carries
	// server-only endpoint configuration that must never reach the client.
	return superjsonResponse(serializeModelDetail(model));
};
