/**
 * Content-addressed blobs on the `BlobStore` seam (ADR 0152).
 *
 * A blob of this kind is named `<owner>-<sha256>` and is stored once per owner: the same bytes
 * of one user are one blob, and never shared across users, so erasure deletes a user's blobs
 * directly and no user can learn whether another holds a file.
 *
 * - **Cerea hashes.** The digest is computed here, over the bytes as they stream into the
 *   store; a digest a machine or browser sent is only ever compared with it (`expectSha256`).
 * - **A race converges.** Two uploads of the same bytes both stream into the store under a
 *   temporary row. The first to name its row `<owner>-<sha256>` wins the unique index
 *   (`casIndex.ts`); the second gets a duplicate-key error, deletes its copy and returns the
 *   first's blob. Neither caller sees an error.
 * - **Who references what.** The file registry does (`fileRegistry`), by owner and digest.
 *   A blob with no reference is collected by `sweepOrphanContentBlobs`.
 */
import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { ObjectId } from "mongodb";

import type { BlobInfo, BlobStore } from "./types";

/** The bucket these blobs live in. */
export const CAS_BUCKET = "files" as const;

/** A row that is still being written, or lost the race: swept after this long. */
export const CAS_PENDING_GRACE_MS = 60 * 60 * 1000;

export class ContentTooLargeError extends Error {
	constructor(readonly limit: number) {
		super(`The content is larger than the ${limit} bytes allowed`);
		this.name = "ContentTooLargeError";
	}
}

export class ContentHashMismatchError extends Error {
	constructor(
		readonly expected: string,
		readonly actual: string
	) {
		super("The content does not match the digest it was announced with");
		this.name = "ContentHashMismatchError";
	}
}

export const SHA256_HEX = /^[0-9a-f]{64}$/;

export function contentFilename(owner: ObjectId, sha256: string): string {
	return `${owner.toHexString()}-${sha256}`;
}

function isDuplicateKey(err: unknown): boolean {
	return (
		typeof err === "object" &&
		err !== null &&
		((err as { code?: number }).code === 11000 || /E11000|duplicate key/i.test(String(err)))
	);
}

export interface StoredContent {
	blob: BlobInfo;
	sha256: string;
	size: number;
	/** False when the owner already held these bytes: the copy just streamed was discarded. */
	created: boolean;
}

export interface PutContentOptions {
	contentType?: string;
	/** Refuse (and store nothing) once the stream passes this many bytes. */
	maxBytes?: number;
	/** A digest the sender announced. A different one is `ContentHashMismatchError`; nothing is kept. */
	expectSha256?: string;
}

/** The blob this owner holds for these bytes, or null. */
export function findContentBlob(
	store: BlobStore,
	owner: ObjectId,
	sha256: string
): Promise<BlobInfo | null> {
	return store.findOne(CAS_BUCKET, {
		"metadata.cas.owner": owner.toHexString(),
		"metadata.cas.sha256": sha256,
	});
}

/**
 * Store a stream as the owner's blob for its digest, hashing as it goes. Resolves with the blob
 * (the owner's existing one when they already held the bytes). Never trusts a digest from the
 * sender: `expectSha256`, when given, is checked against the one computed here.
 */
export async function putContentBlob(
	store: BlobStore,
	owner: ObjectId,
	body: Readable | Uint8Array,
	options: PutContentOptions = {}
): Promise<StoredContent> {
	const hash = createHash("sha256");
	let size = 0;
	const tap = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			size += chunk.length;
			if (options.maxBytes !== undefined && size > options.maxBytes) {
				callback(new ContentTooLargeError(options.maxBytes));
				return;
			}
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	const source = body instanceof Readable ? body : Readable.from([Buffer.from(body)]);
	source.once("error", (err) => tap.destroy(err));
	source.pipe(tap);

	const id = new ObjectId();
	let info: BlobInfo;
	try {
		info = await store.put(
			CAS_BUCKET,
			{
				id,
				filename: `pending-${id.toHexString()}`,
				...(options.contentType ? { contentType: options.contentType } : {}),
				metadata: { pending: true, casPending: owner.toHexString() },
			},
			tap
		);
	} catch (err) {
		source.destroy();
		// A store that failed halfway may have left a row or an object; a swept leftover is harmless.
		await store.delete(CAS_BUCKET, id).catch(() => undefined);
		throw err;
	}
	const sha256 = hash.digest("hex");

	if (options.expectSha256 && options.expectSha256.toLowerCase() !== sha256) {
		await store.delete(CAS_BUCKET, id).catch(() => undefined);
		throw new ContentHashMismatchError(options.expectSha256, sha256);
	}

	try {
		await store.update(
			CAS_BUCKET,
			{ _id: id },
			{
				$set: {
					filename: contentFilename(owner, sha256),
					"metadata.cas": { owner: owner.toHexString(), sha256 },
				},
				$unset: { "metadata.pending": "", "metadata.casPending": "" },
			}
		);
	} catch (err) {
		if (!isDuplicateKey(err)) {
			await store.delete(CAS_BUCKET, id).catch(() => undefined);
			throw err;
		}
		// The owner already holds these bytes (a concurrent upload won the index): keep theirs.
		await store.delete(CAS_BUCKET, id).catch(() => undefined);
		const existing = await findContentBlob(store, owner, sha256);
		if (!existing) throw err;
		return { blob: existing, sha256, size, created: false };
	}
	const named = await store.stat(CAS_BUCKET, id);
	return {
		blob: named ?? { ...info, filename: contentFilename(owner, sha256) },
		sha256,
		size,
		created: true,
	};
}

/** Delete an owner's blob for a digest. A blob already gone counts as deleted. */
export async function deleteContentBlob(
	store: BlobStore,
	owner: ObjectId,
	sha256: string
): Promise<boolean> {
	const blob = await findContentBlob(store, owner, sha256);
	if (!blob) return false;
	await store.deleteMany(CAS_BUCKET, [blob.id]);
	return true;
}

/** Every digest an owner holds a blob for. */
export async function listContentDigests(store: BlobStore, owner: ObjectId): Promise<string[]> {
	const rows = await store.find(CAS_BUCKET, { "metadata.cas.owner": owner.toHexString() });
	return rows.map((row) => (row.metadata.cas as { sha256: string }).sha256);
}

/** Erasure: every content-addressed blob an owner holds, bytes and rows. Returns how many. */
export async function eraseContentBlobs(store: BlobStore, owner: ObjectId): Promise<number> {
	const rows = await store.find(CAS_BUCKET, {
		$or: [
			{ "metadata.cas.owner": owner.toHexString() },
			{ "metadata.casPending": owner.toHexString() },
		],
	});
	const { deleted } = await store.deleteMany(
		CAS_BUCKET,
		rows.map((row) => row.id)
	);
	return deleted;
}

export async function countContentBlobs(store: BlobStore, owner: ObjectId): Promise<number> {
	return store.count(CAS_BUCKET, {
		$or: [
			{ "metadata.cas.owner": owner.toHexString() },
			{ "metadata.casPending": owner.toHexString() },
		],
	});
}

/**
 * Merge: move the stray's blobs onto the target. A blob whose digest the target already holds is
 * deleted (the target keeps its own, the registry names blobs by owner and digest, so no
 * reference needs repointing). Returns how many blobs moved.
 */
export async function mergeContentBlobs(
	store: BlobStore,
	stray: ObjectId,
	target: ObjectId
): Promise<number> {
	const rows = await store.find(CAS_BUCKET, { "metadata.cas.owner": stray.toHexString() });
	let moved = 0;
	for (const row of rows) {
		const sha256 = (row.metadata.cas as { sha256: string }).sha256;
		try {
			const changed = await store.update(
				CAS_BUCKET,
				{ _id: row.id },
				{
					$set: {
						filename: contentFilename(target, sha256),
						"metadata.cas": { owner: target.toHexString(), sha256 },
					},
				}
			);
			if (changed > 0) moved += 1;
		} catch (err) {
			if (!isDuplicateKey(err)) throw err;
			await store.deleteMany(CAS_BUCKET, [row.id]);
		}
	}
	return moved;
}
