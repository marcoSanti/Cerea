/**
 * The deployment's default document reader (Administration, Default reader). It reads chat
 * uploads as well as knowledge bases, so it is served whether or not knowledge is on; the value
 * is stored with the knowledge settings. Administrators only, by the gateway's answer.
 */
import { error, json, type RequestHandler } from "@sveltejs/kit";

import { requireAdmin } from "#lib/server/admin.ts";
import { logger } from "#lib/server/logger.ts";
import { OWN_DEFAULT_REFUSED } from "#lib/server/knowledge/extractorResolution.ts";
import { isOwnModelId } from "#lib/utils/ownModel.ts";

export const GET: RequestHandler = async ({ locals }) => {
	await requireAdmin(locals);
	const { adminReader } = await import("#lib/server/knowledge/service.ts");
	return json(await adminReader(locals.token));
};

export const PUT: RequestHandler = async ({ locals, request }) => {
	const identity = await requireAdmin(locals);
	const body = (await request.json().catch(() => null)) as { extractor_model?: unknown } | null;
	const model = body?.extractor_model;
	if (model !== null && typeof model !== "string") {
		error(400, "Expected { extractor_model: string | null }.");
	}
	if (model && isOwnModelId(model)) error(400, OWN_DEFAULT_REFUSED);

	const { writeConfig, adminReader } = await import("#lib/server/knowledge/service.ts");
	await writeConfig(
		{ extractorModel: model || null },
		{ changedBy: identity.email ?? locals.user?.email ?? null }
	);
	logger.info({ reader: model || null }, "document_reader_default_updated");
	return json(await adminReader(locals.token));
};
