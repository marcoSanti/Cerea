/**
 * The links to files an agent showed, kept in step with the file registry (ADR 0150 item 3).
 *
 * A link points at one version of a registry entry. When that version or entry is deleted, the
 * link must stop working. The view-time lookup (`agentSource.ts`) already fails closed; these
 * helpers delete the rows in the same delete paths, so no dead link stays in a list. They touch
 * only `sharedArtifacts`, so the registry can call them without a cycle.
 */
import type { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";

/** Delete the links of these registry entries, or of these versions of one entry. */
export async function deleteAgentShares(
	ownerId: ObjectId,
	fileIds: ObjectId[],
	sha256s?: string[]
): Promise<number> {
	if (fileIds.length === 0 || (sha256s !== undefined && sha256s.length === 0)) return 0;
	const { deletedCount } = await collections.sharedArtifacts.deleteMany({
		ownerId,
		"agent.fileId": { $in: fileIds },
		...(sha256s ? { "snapshot.sha256": { $in: sha256s } } : {}),
	});
	if (deletedCount > 0) {
		logger.info(
			{ audit: "artifact_share", shares: deletedCount, reason: "agent_copy_deleted" },
			"artifact_share_deleted"
		);
	}
	return deletedCount;
}

/**
 * One version per turn replaced another: a link made to the replaced version follows the turn's
 * version, as a chat link does (`repointShares`), whatever bytes it ends with.
 */
export async function repointAgentShares(
	ownerId: ObjectId,
	fileId: ObjectId,
	from: string,
	to: { sha256: string; size: number; mime: string; version: number }
): Promise<void> {
	await collections.sharedArtifacts
		.updateMany(
			{ ownerId, "agent.fileId": fileId, "snapshot.sha256": from },
			{
				$set: {
					"snapshot.sha256": to.sha256,
					"snapshot.size": to.size,
					"snapshot.mime": to.mime,
					"snapshot.version": to.version,
					updatedAt: new Date(),
				},
			}
		)
		.catch((err) => logger.error({ err }, "[share] failed to follow an agent copy's new version"));
}
