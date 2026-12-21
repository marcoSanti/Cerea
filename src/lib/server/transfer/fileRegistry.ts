/**
 * The file registry (ADR 0152, step 1: agent sessions). One row per owner, scope and path, with a
 * list of versions; the registry holds the references to the content-addressed blobs (by owner
 * and sha256), so deleting a version releases its blob unless another version of the owner
 * still uses it, and `sweepOrphanContentBlobs` collects what no row names.
 *
 * Caps (copies per session, bytes per session) are the caller's policy (ADR 0150), enforced
 * before it registers; the registry only keeps `MAX_VERSIONS_PER_FILE`, dropping the oldest.
 */
import { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import {
	CAS_BUCKET,
	CAS_PENDING_GRACE_MS,
	deleteContentBlob,
	eraseContentBlobs,
	mergeContentBlobs,
} from "#lib/server/blobs/contentAddressed.ts";
import {
	scopeKey,
	type FileProvenance,
	type FileScope,
	type FileVersion,
	type RegisteredFile,
} from "#lib/types/FileRegistry.ts";

export const MAX_VERSIONS_PER_FILE = 20;

export interface RegisterVersionInput {
	userId: ObjectId;
	scope: FileScope;
	path: string;
	provenance: FileProvenance;
	version: FileVersion;
}

function isDuplicateKey(err: unknown): boolean {
	return (err as { code?: number })?.code === 11000;
}

/**
 * Add a version to the file at (owner, scope, path), creating the entry on first use. A version
 * whose digest equals the latest one is not added again (the same bytes shown twice are one
 * version); the entry is touched. Returns the entry and whether a version was added.
 */
export async function registerVersion(
	input: RegisterVersionInput
): Promise<{ file: RegisteredFile; added: boolean }> {
	const key = scopeKey(input.scope);
	const filter = { userId: input.userId, scopeKey: key, path: input.path };
	for (let attempt = 0; attempt < 3; attempt++) {
		const existing = await collections.fileRegistry.findOne(filter);
		if (!existing) {
			const now = new Date();
			const row: RegisteredFile = {
				_id: new ObjectId(),
				userId: input.userId,
				scope: input.scope,
				scopeKey: key,
				path: input.path,
				provenance: input.provenance,
				versions: [input.version],
				createdAt: now,
				updatedAt: now,
			};
			try {
				await collections.fileRegistry.insertOne(row);
				return { file: row, added: true };
			} catch (err) {
				if (isDuplicateKey(err)) continue; // a concurrent first registration: fold into it
				throw err;
			}
		}
		const latest = existing.versions.at(-1);
		if (latest?.sha256 === input.version.sha256) {
			const now = new Date();
			await collections.fileRegistry.updateOne({ _id: existing._id }, { $set: { updatedAt: now } });
			return { file: { ...existing, updatedAt: now }, added: false };
		}
		const versions = [...existing.versions, input.version];
		const dropped = versions.splice(0, Math.max(versions.length - MAX_VERSIONS_PER_FILE, 0));
		const updated = await collections.fileRegistry.findOneAndUpdate(
			{ _id: existing._id, updatedAt: existing.updatedAt },
			{ $set: { versions, provenance: input.provenance, updatedAt: new Date() } },
			{ returnDocument: "after" }
		);
		if (!updated) continue; // lost a race with another registration: re-read and retry
		await releaseDigests(
			input.userId,
			dropped.map((v) => v.sha256)
		);
		return { file: updated, added: true };
	}
	throw new Error("Could not register the file version: too much contention");
}

export function getFile(userId: ObjectId, fileId: ObjectId): Promise<RegisteredFile | null> {
	return collections.fileRegistry.findOne({ _id: fileId, userId });
}

export function findFile(
	userId: ObjectId,
	scope: FileScope,
	path: string
): Promise<RegisteredFile | null> {
	return collections.fileRegistry.findOne({ userId, scopeKey: scopeKey(scope), path });
}

export function listScopeFiles(userId: ObjectId, scope: FileScope): Promise<RegisteredFile[]> {
	return collections.fileRegistry
		.find({ userId, scopeKey: scopeKey(scope) })
		.sort({ path: 1 })
		.toArray();
}

/** Delete the blobs of these digests unless some registry row of the owner still names them. */
async function releaseDigests(userId: ObjectId, digests: string[]): Promise<void> {
	for (const sha256 of new Set(digests)) {
		const stillUsed = await collections.fileRegistry.countDocuments(
			{ userId, "versions.sha256": sha256 },
			{ limit: 1 }
		);
		if (!stillUsed) await deleteContentBlob(collections.blobStore, userId, sha256);
	}
}

/** Delete one file entry, releasing its blobs. */
export async function deleteFile(userId: ObjectId, fileId: ObjectId): Promise<boolean> {
	const row = await collections.fileRegistry.findOneAndDelete({ _id: fileId, userId });
	if (!row) return false;
	await releaseDigests(
		userId,
		row.versions.map((v) => v.sha256)
	);
	return true;
}

/** Delete versions of a file by digest ("delete older versions"); the entry goes with its last version. */
export async function deleteVersions(
	userId: ObjectId,
	fileId: ObjectId,
	sha256s: string[]
): Promise<boolean> {
	const row = await getFile(userId, fileId);
	if (!row) return false;
	const drop = new Set(sha256s);
	const kept = row.versions.filter((v) => !drop.has(v.sha256));
	if (kept.length === 0) return deleteFile(userId, fileId);
	await collections.fileRegistry.updateOne(
		{ _id: fileId, userId },
		{ $set: { versions: kept, updatedAt: new Date() } }
	);
	await releaseDigests(userId, sha256s);
	return true;
}

/** Erasure (ahead of the blob cleanup, which it then performs): the owner's rows, then their blobs. */
export async function eraseFileRegistry(userId: ObjectId): Promise<number> {
	const { deletedCount } = await collections.fileRegistry.deleteMany({ userId });
	await eraseContentBlobs(collections.blobStore, userId);
	return deletedCount;
}

/**
 * Merge: move the stray's entries onto the target. An entry that collides on scope and path with
 * one the target holds is folded into it: the stray's versions the target lacks (by digest) are
 * added in date order, the stray's row is dropped. Blobs follow (`mergeContentBlobs`).
 */
export async function mergeFileRegistry(stray: ObjectId, target: ObjectId): Promise<number> {
	const rows = await collections.fileRegistry.find({ userId: stray }).toArray();
	let moved = 0;
	for (const row of rows) {
		const mine = await collections.fileRegistry.findOne({
			userId: target,
			scopeKey: row.scopeKey,
			path: row.path,
		});
		if (!mine) {
			await collections.fileRegistry.updateOne({ _id: row._id }, { $set: { userId: target } });
			moved += 1;
			continue;
		}
		const have = new Set(mine.versions.map((v) => v.sha256));
		const versions = [...mine.versions, ...row.versions.filter((v) => !have.has(v.sha256))]
			.sort((a, b) => a.at.getTime() - b.at.getTime())
			.slice(-MAX_VERSIONS_PER_FILE);
		await collections.fileRegistry.updateOne({ _id: mine._id }, { $set: { versions } });
		await collections.fileRegistry.deleteOne({ _id: row._id });
		moved += 1;
	}
	await mergeContentBlobs(collections.blobStore, stray, target);
	return moved;
}

/**
 * One mark-and-sweep: content-addressed blobs that no registry version names (older than the
 * grace period, so a blob just stored and not yet registered is safe), rows still `pending`
 * after the grace period (a crash mid-write), and expired tickets with their staged chunks.
 */
export async function sweepTransfer(now = new Date()): Promise<{
	blobs: number;
	pending: number;
	tickets: number;
}> {
	const cutoff = new Date(now.getTime() - CAS_PENDING_GRACE_MS);
	const store = collections.blobStore;
	let blobs = 0;
	const ids: ObjectId[] = [];
	for await (const blob of store.iterate(CAS_BUCKET, {
		"metadata.cas.sha256": { $exists: true },
		uploadDate: { $lt: cutoff },
	})) {
		const cas = blob.metadata.cas as { owner: string; sha256: string };
		const used = await collections.fileRegistry.countDocuments(
			{ userId: new ObjectId(cas.owner), "versions.sha256": cas.sha256 },
			{ limit: 1 }
		);
		if (!used) ids.push(blob.id);
	}
	if (ids.length) blobs = (await store.deleteMany(CAS_BUCKET, ids)).deleted;
	const stale = await store.find(CAS_BUCKET, {
		"metadata.pending": true,
		"metadata.casPending": { $exists: true },
		uploadDate: { $lt: cutoff },
	});
	const pending = stale.length
		? (
				await store.deleteMany(
					CAS_BUCKET,
					stale.map((b) => b.id)
				)
			).deleted
		: 0;
	const expired = await collections.transferTickets
		.find({ expiresAt: { $lt: now } })
		.project<{ _id: ObjectId }>({ _id: 1 })
		.toArray();
	let tickets = 0;
	if (expired.length) {
		const expiredIds = expired.map((t) => t._id);
		await collections.transferChunks.deleteMany({ uploadId: { $in: expiredIds } });
		tickets = (await collections.transferTickets.deleteMany({ _id: { $in: expiredIds } }))
			.deletedCount;
	}
	return { blobs, pending, tickets };
}
