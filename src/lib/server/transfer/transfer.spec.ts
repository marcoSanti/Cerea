/* eslint-disable @typescript-eslint/no-non-null-assertion -- specs assert presence first */
/**
 * ADR 0152 step 1: content-addressed blobs, the file registry, tickets, the resumable upload
 * (tus) and the Range download. The routes run through the real `handle` hook (no cookie, so
 * the login wall is what a ticket-only caller meets).
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";

import { collections, ready } from "#lib/server/database.ts";
import { testRequest } from "#lib/server/__tests__/testRequest.ts";
import { cleanupTestData } from "#lib/server/api/__tests__/testHelpers.ts";
import { removeBlobs } from "#lib/server/blobs/testing.ts";
import {
	ContentHashMismatchError,
	ContentTooLargeError,
	findContentBlob,
	putContentBlob,
} from "#lib/server/blobs/contentAddressed.ts";
import * as upload from "../../../routes/api/v2/transfer/files/[[id]]/+server";
import * as download from "../../../routes/api/v2/transfer/blob/+server";
import { OpError } from "#lib/types/machineProtocol.ts";
import {
	authenticateTicket,
	mintDownloadTicket,
	mintUploadTicket,
	TICKET_HEADER,
	MACHINE_HEADER,
} from "./tickets";
import {
	deleteFile,
	deleteVersions,
	eraseFileRegistry,
	findFile,
	MAX_VERSIONS_PER_FILE,
	mergeFileRegistry,
	registerVersion,
	sweepTransfer,
} from "./fileRegistry";
import { copyFromMachine, copyToMachine } from "./agentFiles";
import type { FileVersion } from "#lib/types/FileRegistry.ts";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const store = () => collections.blobStore;
const scope = (sessionId = "s1") => ({ kind: "agentSession" as const, deviceId: "d1", sessionId });
const b64 = (s: string) => Buffer.from(s).toString("base64");

beforeAll(async () => {
	await ready;
	await store().ensureIndexes();
});
afterEach(async () => {
	await removeBlobs();
	await Promise.all([
		collections.fileRegistry.deleteMany({}),
		collections.transferTickets.deleteMany({}),
		collections.transferChunks.deleteMany({}),
	]);
	await cleanupTestData();
});

function version(bytes: Buffer, extra: Partial<FileVersion> = {}): FileVersion {
	return {
		sha256: sha(bytes),
		size: bytes.length,
		mime: "text/plain",
		author: "agent",
		at: new Date(),
		...extra,
	};
}

describe("content-addressed blobs", () => {
	it("hashes while streaming and names the blob <owner>-<sha256>", async () => {
		const owner = new ObjectId();
		const bytes = Buffer.from("hello world");
		const r = await putContentBlob(store(), owner, Readable.from([bytes]));
		expect(r.sha256).toBe(sha(bytes));
		expect(r.created).toBe(true);
		expect(r.blob.filename).toBe(`${owner.toHexString()}-${sha(bytes)}`);
		expect((await store().read("files", r.blob.id)).equals(bytes)).toBe(true);
	});

	it("stores the same bytes of one owner once, and never shares them across owners", async () => {
		const a = new ObjectId();
		const b = new ObjectId();
		const bytes = Buffer.from("same bytes");
		const first = await putContentBlob(store(), a, bytes);
		const second = await putContentBlob(store(), a, bytes);
		expect(second.created).toBe(false);
		expect(second.blob.id.equals(first.blob.id)).toBe(true);
		const other = await putContentBlob(store(), b, bytes);
		expect(other.blob.id.equals(first.blob.id)).toBe(false);
		expect(await store().count("files", { "metadata.cas.sha256": sha(bytes) })).toBe(2);
	});

	it("converges when two uploads of the same bytes race", async () => {
		const owner = new ObjectId();
		const bytes = Buffer.alloc(300_000, 7);
		const results = await Promise.all(
			Array.from({ length: 6 }, () => putContentBlob(store(), owner, Readable.from([bytes])))
		);
		expect(new Set(results.map((r) => r.blob.id.toHexString())).size).toBe(1);
		expect(results.filter((r) => r.created)).toHaveLength(1);
		// Losers deleted their copies: one blob, no pending rows.
		expect(await store().count("files", {})).toBe(1);
		expect((await findContentBlob(store(), owner, sha(bytes)))?.id.equals(results[0].blob.id)).toBe(
			true
		);
	});

	it("never trusts a client digest, and keeps nothing on a mismatch or an oversize stream", async () => {
		const owner = new ObjectId();
		await expect(
			putContentBlob(store(), owner, Buffer.from("abc"), { expectSha256: sha("other") })
		).rejects.toBeInstanceOf(ContentHashMismatchError);
		await expect(
			putContentBlob(store(), owner, Buffer.alloc(100), { maxBytes: 10 })
		).rejects.toBeInstanceOf(ContentTooLargeError);
		expect(await store().count("files", {})).toBe(0);
		const ok = await putContentBlob(store(), owner, Buffer.from("abc"), {
			expectSha256: sha("abc").toUpperCase(),
		});
		expect(ok.sha256).toBe(sha("abc"));
	});
});

describe("tickets", () => {
	const headers = (secret: string, machine?: string) =>
		new Headers({ [TICKET_HEADER]: secret, ...(machine ? { [MACHINE_HEADER]: machine } : {}) });

	it("authenticates by secret, direction, machine, expiry and use", async () => {
		const userId = new ObjectId();
		const t = await mintUploadTicket({ userId, deviceId: "d1", maxSize: 100 });
		expect(t.ticket.startsWith("ctk_")).toBe(true);
		// Only a hash is stored.
		const row = await collections.transferTickets.findOne({ _id: new ObjectId(t.id) });
		expect(JSON.stringify(row)).not.toContain(t.ticket);

		expect((await authenticateTicket(headers(t.ticket, "d1"), "upload"))._id.toHexString()).toBe(
			t.id
		);
		await expect(authenticateTicket(new Headers(), "upload")).rejects.toMatchObject({
			status: 401,
		});
		await expect(authenticateTicket(headers("ctk_nope", "d1"), "upload")).rejects.toMatchObject({
			status: 401,
		});
		await expect(authenticateTicket(headers(t.ticket, "d1"), "download")).rejects.toMatchObject({
			status: 401,
		});
		await expect(authenticateTicket(headers(t.ticket, "other"), "upload")).rejects.toMatchObject({
			status: 403,
		});
		await expect(authenticateTicket(headers(t.ticket), "upload")).rejects.toMatchObject({
			status: 403,
		});
		await expect(
			authenticateTicket(headers(t.ticket, "d1"), "upload", new Date(t.expiresAt.getTime() + 1))
		).rejects.toMatchObject({ status: 410 });
		await collections.transferTickets.updateOne(
			{ _id: new ObjectId(t.id) },
			{ $set: { consumedAt: new Date() } }
		);
		await expect(authenticateTicket(headers(t.ticket, "d1"), "upload")).rejects.toMatchObject({
			status: 410,
		});
	});

	it("binds a download ticket to a blob the owner holds, by digest and size", async () => {
		const owner = new ObjectId();
		const stored = await putContentBlob(store(), owner, Buffer.from("data"));
		expect(await mintDownloadTicket({ userId: new ObjectId(), sha256: stored.sha256 })).toBeNull();
		const t = await mintDownloadTicket({ userId: owner, sha256: stored.sha256 });
		expect(t?.size).toBe(4);
		const row = await collections.transferTickets.findOne({ _id: new ObjectId(t!.id) });
		expect(row).toMatchObject({ direction: "download", sha256: stored.sha256, maxSize: 4 });
	});
});

describe("resumable upload (tus)", () => {
	const URL_BASE = "http://localhost/api/v2/transfer/files";
	const ROUTE = "/api/v2/transfer/files/[[id]]";
	const tus = (
		method: "POST" | "PATCH" | "HEAD",
		url: string,
		ticket: string,
		headers: Record<string, string> = {},
		body?: Buffer
	) =>
		testRequest(upload[method], {
			method,
			path: url.replace("http://localhost", ""),
			routeId: ROUTE,
			headers: {
				"tus-resumable": "1.0.0",
				[TICKET_HEADER]: ticket,
				[MACHINE_HEADER]: "d1",
				...(body
					? {
							"content-type": "application/offset+octet-stream",
							"content-length": String(body.length),
						}
					: {}),
				...headers,
			},
			...(body ? { body: new Uint8Array(body) } : {}),
		});

	async function create(size: number, userId = new ObjectId(), meta = "", maxSize = 1_000_000) {
		const t = await mintUploadTicket({ userId, deviceId: "d1", sessionId: "s1", maxSize });
		const res = await tus("POST", URL_BASE, t.ticket, {
			"upload-length": String(size),
			...(meta ? { "upload-metadata": meta } : {}),
		});
		return { t, res, userId };
	}

	it("uploads in pieces, resumes from HEAD, and stores the blob under Cerea's own digest", async () => {
		const bytes = Buffer.from(Array.from({ length: 10_000 }, (_, i) => i % 251));
		const { t, res, userId } = await create(bytes.length, undefined, `sha256 ${b64(sha(bytes))}`);
		expect(res.status).toBe(201);
		const location = res.headers.get("location")!;
		expect(location.endsWith(`/api/v2/transfer/files/${t.id}`)).toBe(true);

		const first = await tus(
			"PATCH",
			location,
			t.ticket,
			{ "upload-offset": "0" },
			bytes.subarray(0, 4000)
		);
		expect(first.status).toBe(204);
		const head = await tus("HEAD", location, t.ticket);
		expect(head.headers.get("upload-offset")).toBe("4000");
		const rest = await tus(
			"PATCH",
			location,
			t.ticket,
			{ "upload-offset": "4000" },
			bytes.subarray(4000)
		);
		expect(rest.status).toBe(204);

		const row = await collections.transferTickets.findOne({ _id: new ObjectId(t.id) });
		expect(row?.upload).toMatchObject({
			status: "complete",
			sha256: sha(bytes),
			size: bytes.length,
		});
		expect(row?.consumedAt).toBeTruthy();
		const blob = await findContentBlob(store(), userId, sha(bytes));
		expect((await store().read("files", blob!.id)).equals(bytes)).toBe(true);
		expect(await collections.transferChunks.countDocuments({ uploadId: new ObjectId(t.id) })).toBe(
			0
		);
		// Single use: the ticket cannot touch the upload again.
		expect((await tus("HEAD", location, t.ticket)).status).toBe(410);
	});

	it("rejects a wrong offset without changing the upload", async () => {
		const { t, res } = await create(100);
		const location = res.headers.get("location")!;
		await tus("PATCH", location, t.ticket, { "upload-offset": "0" }, Buffer.alloc(40));
		const bad = await tus("PATCH", location, t.ticket, { "upload-offset": "10" }, Buffer.alloc(40));
		expect(bad.status).toBe(409);
		expect((await tus("HEAD", location, t.ticket)).headers.get("upload-offset")).toBe("40");
	});

	it("refuses a digest the client announced that Cerea did not compute (460), keeping nothing", async () => {
		const bytes = Buffer.from("the real bytes");
		const { t, res, userId } = await create(
			bytes.length,
			undefined,
			`sha256 ${b64(sha("something else"))}`
		);
		const location = res.headers.get("location")!;
		const done = await tus("PATCH", location, t.ticket, { "upload-offset": "0" }, bytes);
		expect(done.status).toBe(460);
		expect(await findContentBlob(store(), userId, sha(bytes))).toBeNull();
		expect(await store().count("files", {})).toBe(0);
		const row = await collections.transferTickets.findOne({ _id: new ObjectId(t.id) });
		expect(row?.upload?.status).toBe("failed");
	});

	it("refuses a declared size over the ticket's cap, and a second creation", async () => {
		const over = await create(5000, undefined, "", 1000);
		expect(over.res.status).toBe(413);
		const { t, res } = await create(10);
		expect(res.status).toBe(201);
		const again = await tus("POST", URL_BASE, t.ticket, { "upload-length": "10" });
		expect(again.status).toBe(409);
	});

	it("is ticket-only: no ticket, another ticket's upload, another machine and an expired ticket all fail", async () => {
		const { t, res } = await create(10);
		const location = res.headers.get("location")!;
		const noTicket = await testRequest(upload.HEAD, {
			method: "HEAD",
			path: new URL(location, URL_BASE).pathname,
			routeId: ROUTE,
			headers: { "tus-resumable": "1.0.0" },
		});
		expect(noTicket.status).toBe(401);
		const other = await mintUploadTicket({ userId: new ObjectId(), deviceId: "d1", maxSize: 100 });
		expect((await tus("HEAD", location, other.ticket)).status).toBe(403);
		const wrongMachine = await tus("HEAD", location, t.ticket, { [MACHINE_HEADER]: "d2" });
		expect(wrongMachine.status).toBe(403);
		await collections.transferTickets.updateOne(
			{ _id: new ObjectId(t.id) },
			{ $set: { expiresAt: new Date(Date.now() - 1000) } }
		);
		expect((await tus("HEAD", location, t.ticket)).status).toBe(410);
	});

	it("two uploads of the same bytes by one owner end as one blob", async () => {
		const bytes = Buffer.alloc(5000, 3);
		const userId = new ObjectId();
		const run = async () => {
			const { t, res } = await create(bytes.length, userId);
			await tus("PATCH", res.headers.get("location")!, t.ticket, { "upload-offset": "0" }, bytes);
		};
		await Promise.all([run(), run(), run()]);
		expect(await store().count("files", { "metadata.cas.sha256": sha(bytes) })).toBe(1);
		expect(await store().count("files", {})).toBe(1);
	});
});

describe("Range download", () => {
	const ROUTE = "/api/v2/transfer/blob";
	const get = (ticket: string, range?: string, method: "GET" | "HEAD" = "GET") =>
		testRequest(download[method], {
			method,
			path: "/api/v2/transfer/blob",
			routeId: ROUTE,
			headers: { [TICKET_HEADER]: ticket, [MACHINE_HEADER]: "d1", ...(range ? { range } : {}) },
		});
	const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

	async function ticketFor() {
		const userId = new ObjectId();
		const stored = await putContentBlob(store(), userId, bytes);
		return {
			userId,
			t: (await mintDownloadTicket({ userId, deviceId: "d1", sha256: stored.sha256 }))!,
		};
	}

	it("serves the whole blob with its digest, and ranges as 206", async () => {
		const { t } = await ticketFor();
		const part = await get(t.ticket, "bytes=10-19");
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe("bytes 10-19/1000");
		expect(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(10, 20))).toBe(true);
		const head = await get(t.ticket, undefined, "HEAD");
		expect(head.status, await head.text()).toBe(200);
		expect(head.headers.get("x-content-sha256")).toBe(sha(bytes));
		expect(head.headers.get("accept-ranges")).toBe("bytes");
		expect((await get(t.ticket, "bytes=2000-")).status).toBe(416);
		const row = await collections.transferTickets.findOne({ _id: new ObjectId(t.id) });
		expect(row?.consumedAt).toBeUndefined(); // nothing so far reached the last byte
	});

	it("is used up when the last byte has been sent", async () => {
		const { t } = await ticketFor();
		const tail = await get(t.ticket, "bytes=900-");
		expect(Buffer.from(await tail.arrayBuffer()).equals(bytes.subarray(900))).toBe(true);
		await new Promise((r) => setTimeout(r, 50));
		expect((await get(t.ticket)).status).toBe(410);
	});

	it("refuses another machine, an upload ticket and no ticket", async () => {
		const { t } = await ticketFor();
		const wrong = await testRequest(download.GET, {
			path: "/api/v2/transfer/blob",
			routeId: ROUTE,
			headers: { [TICKET_HEADER]: t.ticket, [MACHINE_HEADER]: "x" },
		});
		expect(wrong.status).toBe(403);
		const up = await mintUploadTicket({ userId: new ObjectId(), deviceId: "d1", maxSize: 10 });
		expect((await get(up.ticket)).status).toBe(401);
		expect(
			(await testRequest(download.GET, { path: "/api/v2/transfer/blob", routeId: ROUTE })).status
		).toBe(401);
	});
});

describe("file registry", () => {
	it("keeps one entry per owner, scope and path with a version list, deduping the latest digest", async () => {
		const userId = new ObjectId();
		const a = Buffer.from("one");
		const b = Buffer.from("two");
		const prov = {
			kind: "machine" as const,
			deviceId: "d1",
			sessionId: "s1",
			workspaceId: "w",
			path: "a.txt",
		};
		const r1 = await registerVersion({
			userId,
			scope: scope(),
			path: "a.txt",
			provenance: prov,
			version: version(a),
		});
		const same = await registerVersion({
			userId,
			scope: scope(),
			path: "a.txt",
			provenance: prov,
			version: version(a),
		});
		expect(same.added).toBe(false);
		const r2 = await registerVersion({
			userId,
			scope: scope(),
			path: "a.txt",
			provenance: prov,
			version: version(b),
		});
		expect(r2.added).toBe(true);
		expect(r2.file._id.equals(r1.file._id)).toBe(true);
		expect(r2.file.versions.map((v) => v.sha256)).toEqual([sha(a), sha(b)]);
		// Another session of the same path is its own entry.
		const other = await registerVersion({
			userId,
			scope: scope("s2"),
			path: "a.txt",
			provenance: prov,
			version: version(a),
		});
		expect(other.file._id.equals(r1.file._id)).toBe(false);
		expect(await collections.fileRegistry.countDocuments({ userId })).toBe(2);
	});

	it("drops the oldest version past the cap and releases its blob", async () => {
		const userId = new ObjectId();
		const prov = { kind: "upload" as const };
		for (let i = 0; i < MAX_VERSIONS_PER_FILE + 2; i++) {
			const bytes = Buffer.from(`v${i}`);
			await putContentBlob(store(), userId, bytes);
			await registerVersion({
				userId,
				scope: scope(),
				path: "p",
				provenance: prov,
				version: version(bytes),
			});
		}
		const row = await findFile(userId, scope(), "p");
		expect(row?.versions).toHaveLength(MAX_VERSIONS_PER_FILE);
		expect(await findContentBlob(store(), userId, sha("v0"))).toBeNull();
		expect(await findContentBlob(store(), userId, sha("v21"))).not.toBeNull();
	});

	it("releases a blob only when no entry of the owner names it", async () => {
		const userId = new ObjectId();
		const bytes = Buffer.from("shared");
		await putContentBlob(store(), userId, bytes);
		const prov = { kind: "upload" as const };
		const a = await registerVersion({
			userId,
			scope: scope(),
			path: "a",
			provenance: prov,
			version: version(bytes),
		});
		const b = await registerVersion({
			userId,
			scope: scope(),
			path: "b",
			provenance: prov,
			version: version(bytes),
		});
		await deleteFile(userId, a.file._id);
		expect(await findContentBlob(store(), userId, sha(bytes))).not.toBeNull();
		await deleteVersions(userId, b.file._id, [sha(bytes)]);
		expect(await findContentBlob(store(), userId, sha(bytes))).toBeNull();
		expect(await collections.fileRegistry.countDocuments({ userId })).toBe(0);
	});

	it("sweeps unreferenced blobs past the grace period only", async () => {
		const userId = new ObjectId();
		const kept = Buffer.from("kept");
		const orphan = Buffer.from("orphan");
		await putContentBlob(store(), userId, kept);
		await putContentBlob(store(), userId, orphan);
		await registerVersion({
			userId,
			scope: scope(),
			path: "k",
			provenance: { kind: "upload" },
			version: version(kept),
		});
		expect((await sweepTransfer()).blobs).toBe(0); // inside the grace period
		const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
		expect((await sweepTransfer(later)).blobs).toBe(1);
		expect(await findContentBlob(store(), userId, sha(orphan))).toBeNull();
		expect(await findContentBlob(store(), userId, sha(kept))).not.toBeNull();
	});

	it("sweeps expired tickets with their staged chunks", async () => {
		const t = await mintUploadTicket({ userId: new ObjectId(), maxSize: 10, ttlMs: 1000 });
		await collections.transferChunks.insertOne({
			_id: new ObjectId(),
			uploadId: new ObjectId(t.id),
			userId: new ObjectId(),
			start: 0,
			data: new (await import("mongodb")).Binary(Buffer.from("x")),
			expiresAt: t.expiresAt,
		});
		const r = await sweepTransfer(new Date(Date.now() + 10_000));
		expect(r.tickets).toBe(1);
		expect(await collections.transferChunks.countDocuments({})).toBe(0);
	});

	it("merges by folding colliding entries and moving blobs; erases rows then blobs", async () => {
		const stray = new ObjectId();
		const target = new ObjectId();
		const prov = { kind: "upload" as const };
		const x = Buffer.from("x");
		const y = Buffer.from("y");
		const z = Buffer.from("z");
		for (const [u, bytes] of [
			[stray, x],
			[stray, y],
			[target, x],
			[target, z],
		] as const)
			await putContentBlob(store(), u, bytes);
		await registerVersion({
			userId: stray,
			scope: scope(),
			path: "f",
			provenance: prov,
			version: version(x, { at: new Date(1) }),
		});
		await registerVersion({
			userId: stray,
			scope: scope(),
			path: "f",
			provenance: prov,
			version: version(y, { at: new Date(2) }),
		});
		await registerVersion({
			userId: stray,
			scope: scope(),
			path: "only-stray",
			provenance: prov,
			version: version(x),
		});
		await registerVersion({
			userId: target,
			scope: scope(),
			path: "f",
			provenance: prov,
			version: version(x, { at: new Date(1) }),
		});
		await registerVersion({
			userId: target,
			scope: scope(),
			path: "f",
			provenance: prov,
			version: version(z, { at: new Date(3) }),
		});

		await mergeFileRegistry(stray, target);
		expect(await collections.fileRegistry.countDocuments({ userId: stray })).toBe(0);
		const f = await findFile(target, scope(), "f");
		expect(f?.versions.map((v) => v.sha256)).toEqual([sha(x), sha(y), sha(z)]);
		expect(await findFile(target, scope(), "only-stray")).not.toBeNull();
		for (const bytes of [x, y, z])
			expect(await findContentBlob(store(), target, sha(bytes))).not.toBeNull();
		expect(await store().count("files", { "metadata.cas.owner": stray.toHexString() })).toBe(0);
		expect(await store().count("files", { "metadata.cas.owner": target.toHexString() })).toBe(3);

		await eraseFileRegistry(target);
		expect(await collections.fileRegistry.countDocuments({ userId: target })).toBe(0);
		expect(await store().count("files", {})).toBe(0);
	});
});

describe("copies between a machine and Cerea", () => {
	// A fake machine that uploads over the real endpoint, as galopin does.
	function fakePush(bytes: Buffer, claim = sha(bytes)) {
		return async (args: { ticket: string }) => {
			const id = (await collections.transferTickets.findOne({
				tokenHash: sha(args.ticket),
			}))!._id.toHexString();
			const h = { [TICKET_HEADER]: args.ticket, [MACHINE_HEADER]: "d1", "tus-resumable": "1.0.0" };
			const created = await testRequest(upload.POST, {
				method: "POST",
				path: "/api/v2/transfer/files",
				routeId: "/api/v2/transfer/files/[[id]]",
				headers: { ...h, "upload-length": String(bytes.length) },
			});
			expect(created.status).toBe(201);
			const done = await testRequest(upload.PATCH, {
				method: "PATCH",
				path: `/api/v2/transfer/files/${id}`,
				routeId: "/api/v2/transfer/files/[[id]]",
				headers: {
					...h,
					"upload-offset": "0",
					"content-type": "application/offset+octet-stream",
					"content-length": String(bytes.length),
				},
				body: new Uint8Array(bytes),
			});
			expect(done.status).toBe(204);
			return { sha256: claim, size: bytes.length, revision: "1:2:3:4" };
		};
	}
	const input = (userId: ObjectId) => ({
		userId,
		deviceId: "d1",
		sessionId: "s1",
		workspaceId: "w",
		path: "out/report.md",
		mime: "text/markdown",
	});

	it("copyFromMachine registers a version with provenance and the machine's revision", async () => {
		const userId = new ObjectId();
		const bytes = Buffer.from("# report");
		const r = await copyFromMachine(
			{ filesPush: fakePush(bytes) },
			{ ...input(userId), shownRevision: "9:9:9:9" }
		);
		expect(r.version).toMatchObject({
			sha256: sha(bytes),
			size: 8,
			mime: "text/markdown",
			author: "agent",
			revision: "1:2:3:4",
		});
		expect(r.file.provenance).toMatchObject({
			kind: "machine",
			deviceId: "d1",
			sessionId: "s1",
			path: "out/report.md",
			shownRevision: "9:9:9:9",
		});
		expect(await findContentBlob(store(), userId, sha(bytes))).not.toBeNull();
	});

	it("rejects a machine whose reported digest is not the one Cerea computed", async () => {
		const bytes = Buffer.from("real");
		await expect(
			copyFromMachine({ filesPush: fakePush(bytes, sha("lie")) }, input(new ObjectId()))
		).rejects.toBeInstanceOf(OpError);
	});

	it("fails when the machine never finished the upload", async () => {
		await expect(
			copyFromMachine(
				{ filesPush: async () => ({ sha256: sha("x"), size: 1, revision: "r" }) },
				input(new ObjectId())
			)
		).rejects.toMatchObject({ code: "unavailable" });
	});

	it("copyToMachine mints a download ticket bound to the version's digest", async () => {
		const userId = new ObjectId();
		const bytes = Buffer.from("payload");
		const { file } = await copyFromMachine({ filesPush: fakePush(bytes) }, input(userId));
		let seen: { ticket: string; sha256: string; ifRevision: string | null } | undefined;
		const out = await copyToMachine(
			{
				filesPull: async (args) => {
					seen = args;
					const res = await testRequest(download.GET, {
						path: "/api/v2/transfer/blob",
						routeId: "/api/v2/transfer/blob",
						headers: { [TICKET_HEADER]: args.ticket, [MACHINE_HEADER]: "d1" },
					});
					expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
					return { entry: {} as never, sha256: sha(bytes), size: bytes.length };
				},
			},
			{
				userId,
				fileId: file._id,
				deviceId: "d1",
				workspaceId: "w",
				path: "x.txt",
				ifRevision: null,
			}
		);
		expect(seen).toMatchObject({ sha256: sha(bytes), ifRevision: null });
		expect(out.sha256).toBe(sha(bytes));
		await expect(
			copyToMachine(
				{ filesPull: async () => ({ entry: {} as never, sha256: "0".repeat(64), size: 1 }) },
				{ userId, fileId: file._id, deviceId: "d1", workspaceId: "w", path: "x", ifRevision: null }
			)
		).rejects.toMatchObject({ code: "backend" });
		await expect(
			copyToMachine(
				{ filesPull: async () => ({ entry: {} as never, sha256: "", size: 0 }) },
				{
					userId: new ObjectId(),
					fileId: file._id,
					deviceId: "d1",
					workspaceId: "w",
					path: "x",
					ifRevision: null,
				}
			)
		).rejects.toMatchObject({ code: "not_found" });
	});
});
