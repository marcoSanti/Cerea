/**
 * Who references a content-addressed blob of an owner, and releasing the ones nobody does.
 * Two kinds of row name a blob: the file registry (a version's file and its manifest) and the
 * link of an agent's page (`SharedArtifact.agent.bundleSha256`: the page bundled once, ADR 0150
 * item 3). Kept apart from `fileRegistry.ts` so the share helpers can release without a cycle.
 */
import type { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import { CAS_PENDING_GRACE_MS, deleteContentBlob } from "#lib/server/blobs/contentAddressed.ts";

/** True when some row of the owner names the digest: a registry version (or its manifest), or a link's bundled page. */
export async function isReferenced(userId: ObjectId, sha256: string): Promise<boolean> {
	const inRegistry =
		(await collections.fileRegistry.countDocuments(
			{ userId, $or: [{ "versions.sha256": sha256 }, { "versions.files.sha256": sha256 }] },
			{ limit: 1 }
		)) > 0;
	if (inRegistry) return true;
	return (
		(await collections.sharedArtifacts.countDocuments(
			{ ownerId: userId, "agent.bundleSha256": sha256 },
			{ limit: 1 }
		)) > 0
	);
}

/**
 * Delete the blobs of these digests unless some row of the owner still names them. A blob a
 * dedupe touched within the grace period is skipped (its caller has not registered it yet),
 * and the delete itself is conditional on that, so a dedupe landing between the check and the
 * delete wins (`deleteContentBlobIfIdle`).
 */
export async function releaseDigests(
	userId: ObjectId,
	digests: string[],
	now = new Date()
): Promise<void> {
	const cutoff = new Date(now.getTime() - CAS_PENDING_GRACE_MS);
	for (const sha256 of new Set(digests)) {
		if (await isReferenced(userId, sha256)) continue;
		await deleteContentBlob(collections.blobStore, userId, sha256, cutoff);
	}
}
