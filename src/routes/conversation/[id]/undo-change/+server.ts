import type { RequestHandler } from "./$types";
import { error, json } from "@sveltejs/kit";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections } from "#lib/server/database.ts";
import { ownerCondition } from "#lib/server/identity/ownerCondition.ts";
import { requireLocalConnectors } from "#lib/server/localConnectors.ts";
import { requireSameOriginJson } from "#lib/server/mcp/apps/sameOrigin.ts";
import { UNDO_ID } from "#lib/server/mcp/sharedFolderFiles.ts";
import { undoFileChange, type UndoFailure } from "#lib/server/mcp/undoFileChange.ts";

const bodySchema = z.object({ id: z.string().regex(UNDO_ID) });

const STATUS: Record<UndoFailure, number> = {
	offline: 503,
	changed: 409,
	gone: 410,
	folder: 403,
	missing: 404,
	failed: 502,
};

/** The Undo of a replaced file, from the chat's line: the owner only, by the change's id alone. */
export const POST: RequestHandler = async ({ params, locals, request, url }) => {
	const { userId } = requireLocalConnectors(locals);
	requireSameOriginJson(request, url);
	if (!ObjectId.isValid(params.id)) error(404, "Conversation not found");
	const conversationId = new ObjectId(params.id);
	const conversation = await collections.conversations.findOne(
		{ _id: conversationId, ...ownerCondition(locals) },
		{ projection: { _id: 1 } }
	);
	if (!conversation) error(404, "Conversation not found");
	const parsed = bodySchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, "Invalid request");

	const outcome = await undoFileChange({ conversationId, userId, undoId: parsed.data.id });
	return json(outcome, { status: outcome.ok ? 200 : STATUS[outcome.reason] });
};
