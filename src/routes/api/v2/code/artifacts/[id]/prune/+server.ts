/**
 * "Delete older versions" of an agent artifact: keeps the latest version, deletes the rest with
 * the bytes nothing else names. Owner-only.
 */
import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { ObjectId } from "mongodb";
import { requireCodeAgents } from "#lib/server/codeDevices.ts";
import { deleteVersions, getFile } from "#lib/server/transfer/fileRegistry.ts";

export const POST: RequestHandler = async ({ locals, params }) => {
	await requireCodeAgents(locals);
	if (!locals.user) error(401, "Login required");
	if (!ObjectId.isValid(params.id)) error(404, "No such artifact.");
	const id = new ObjectId(params.id);
	const file = await getFile(locals.user._id, id);
	// Only agent copies are pruned here (other scopes have their own routes).
	if (!file || file.scope.kind !== "agentSession") error(404, "No such artifact.");
	const latest = file.versions.at(-1);
	const older = file.versions.filter((v) => v.sha256 !== latest?.sha256);
	const keptNow = file.versions.map((v) => v.sha256);
	if (!latest || older.length === 0) return json({ deleted: 0, kept: keptNow });
	await deleteVersions(
		locals.user._id,
		id,
		older.map((v) => v.sha256)
	);
	// What was kept, as the server holds it now: the client keeps exactly these.
	const after = await getFile(locals.user._id, id);
	return json({ deleted: older.length, kept: (after?.versions ?? []).map((v) => v.sha256) });
};
