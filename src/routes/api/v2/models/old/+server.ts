import type { RequestHandler } from "@sveltejs/kit";
import { superjsonResponse } from "#lib/server/api/utils/superjsonResponse.ts";
import type { GETOldModelsResponse } from "#lib/server/api/types.ts";

export const GET: RequestHandler = async () => {
	return superjsonResponse([] as GETOldModelsResponse);
};
