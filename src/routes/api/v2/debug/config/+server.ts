import type { RequestHandler } from "@sveltejs/kit";
import { superjsonResponse } from "#lib/server/api/utils/superjsonResponse.ts";
import { config } from "#lib/server/config.ts";
import { requireAdmin } from "#lib/server/api/utils/requireAuth.ts";

export const GET: RequestHandler = async ({ locals }) => {
	requireAdmin(locals);
	const { models } = await import("#lib/server/models.ts");
	return superjsonResponse({
		OPENAI_BASE_URL: config.OPENAI_BASE_URL,
		OPENAI_API_KEY_SET: Boolean(config.OPENAI_API_KEY),
		MODELS_COUNT: models.length,
		NODE_VERSION: process.versions.node,
	});
};
