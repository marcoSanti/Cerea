/* eslint-disable @typescript-eslint/no-non-null-assertion -- specs assert presence first */
/**
 * Agent artifacts' routes (ADR 0150 item 3): the owner-only list, serving of a copy (and of a
 * page's files) and "delete older versions", and the copy route's refusals. The copy itself
 * is covered against a fake machine in `transfer/agentArtifacts.spec.ts`.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/config.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#lib/server/config.ts")>();
	return {
		...actual,
		config: new Proxy(actual.config, {
			get: (t, k) =>
				k === "CODE_AGENTS_ENABLED"
					? "true"
					: k === "CODE_FILES_ENABLED"
						? "true"
						: Reflect.get(t, k),
		}),
	};
});

const world = vi.hoisted(() => ({
	link: {} as Record<string, ((...args: never[]) => unknown) | undefined>,
}));
vi.mock("#lib/server/code/machines.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#lib/server/code/machines.ts")>();
	return {
		...actual,
		// The computer the route asks, replaced by what each test says it answers.
		MachineLink: class {
			constructor() {
				return new Proxy(this, { get: (_t, k) => world.link[k as string] });
			}
		},
	};
});

import { OpError } from "#lib/types/machineProtocol.ts";
import { collections, ready } from "#lib/server/database.ts";
import { putContentBlob } from "#lib/server/blobs/contentAddressed.ts";
import { countBlobs, removeBlobs } from "#lib/server/blobs/testing.ts";
import { registerVersion } from "#lib/server/transfer/fileRegistry.ts";
import type { FileVersion } from "#lib/types/FileRegistry.ts";
import { GET, POST } from "./+server";
import { GET as SERVE } from "./[id]/[sha256]/+server";
import { POST as PRUNE } from "./[id]/prune/+server";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const alice = new ObjectId();
const bob = new ObjectId();
const device = new ObjectId();

beforeAll(async () => {
	await ready;
	await collections.blobStore.ensureIndexes();
});
afterEach(async () => {
	world.link = {};
	await removeBlobs();
	await collections.fileRegistry.deleteMany({});
	await collections.fileScopeUsage.deleteMany({});
	await collections.codeDevices.deleteMany({});
	await collections.sharedArtifacts.deleteMany({});
});

async function pair(userId = alice, over: Record<string, unknown> = {}) {
	await collections.codeDevices.insertOne({
		_id: device,
		userId,
		machineId: `m-${device}`,
		name: "Studio",
		status: "paired",
		...over,
	} as never);
}

async function keep(
	userId: ObjectId,
	path: string,
	versions: { body: string; files?: Record<string, string>; callId?: string }[]
) {
	for (const v of versions) {
		await putContentBlob(collections.blobStore, userId, Buffer.from(v.body));
		const files = [];
		for (const [relPath, body] of Object.entries(v.files ?? {})) {
			await putContentBlob(collections.blobStore, userId, Buffer.from(body));
			files.push({ relPath, sha256: sha(body), size: body.length });
		}
		const version: FileVersion = {
			sha256: sha(v.body),
			size: v.body.length,
			mime: "text/html",
			author: "agent",
			at: new Date(),
			revision: "r1",
			shownRevision: "r1",
			callId: v.callId ?? "call_1",
			...(files.length ? { files } : {}),
		};
		await registerVersion({
			userId,
			scope: { kind: "agentSession", deviceId: device.toHexString(), sessionId: "s1" },
			path,
			provenance: {
				kind: "machine",
				deviceId: device.toHexString(),
				sessionId: "s1",
				workspaceId: "w1",
				path,
			},
			version,
		});
	}
	return (await collections.fileRegistry.findOne({ userId, path }))!;
}

const locals = (userId: ObjectId | null) =>
	userId ? { user: { _id: userId }, sessionId: "x" } : {};
const serve = (
	userId: ObjectId | null,
	id: string,
	digest: string,
	query = ""
): Promise<Response> =>
	Promise.resolve(
		SERVE({
			locals: locals(userId),
			params: { id, sha256: digest },
			url: new URL(`http://x/api/v2/code/artifacts/${id}/${digest}${query}`),
		} as never)
	);

describe("GET: the copies of a session", () => {
	it("lists the owner's copies with the computer's name, and nobody else's", async () => {
		await pair();
		await keep(alice, "out/a.html", [{ body: "<p>1</p>" }, { body: "<p>2</p>", callId: "call_2" }]);
		const url = new URL(`http://x/api/v2/code/artifacts?device=${device}&session=s1`);
		const mine = await (await GET({ locals: locals(alice), url } as never)).json();
		expect(mine.machine).toBe("Studio");
		expect(mine.artifacts).toHaveLength(1);
		expect(mine.artifacts[0].versions.map((v: { callId: string }) => v.callId)).toEqual([
			"call_1",
			"call_2",
		]);
		// the digest of a version is Cerea's, the machine's path is the artifact's
		expect(mine.artifacts[0].path).toBe("out/a.html");
		await expect(GET({ locals: locals(bob), url } as never)).rejects.toMatchObject({
			status: 404,
		});
		await expect(GET({ locals: locals(null), url } as never)).rejects.toMatchObject({
			status: 401,
		});
	});

	it("lists them with the computer offline: they are Cerea's", async () => {
		await pair(alice, { online: false });
		await keep(alice, "out/a.html", [{ body: "x" }]);
		const res = await GET({
			locals: locals(alice),
			url: new URL(`http://x/api/v2/code/artifacts?device=${device}&session=s1`),
		} as never);
		expect((await res.json()).artifacts).toHaveLength(1);
	});
});

describe("serving a copy", () => {
	it("serves the bytes to the owner as an attachment, in a sandbox, typed as plain data", async () => {
		const row = await keep(alice, "out/a.html", [{ body: "<script>alert(1)</script>" }]);
		const res = await serve(alice, row._id.toHexString(), sha("<script>alert(1)</script>"));
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("<script>alert(1)</script>");
		// whatever the registry's label says, it is never served as a page
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="a\.html"/);
		expect(res.headers.get("content-security-policy")).toContain("sandbox");
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.headers.get("cache-control")).toContain("no-store");
	});

	it("refuses a signed-out caller and another user's copy as 'not found'", async () => {
		const row = await keep(alice, "out/a.html", [{ body: "x" }]);
		const id = row._id.toHexString();
		await expect(serve(null, id, sha("x"))).rejects.toMatchObject({ status: 401 });
		await expect(serve(bob, id, sha("x"))).rejects.toMatchObject({ status: 404 });
	});

	it("serves and prunes only agent copies, not a file of another scope kind", async () => {
		const row = await keep(alice, "out/a.html", [{ body: "x" }, { body: "y" }]);
		await collections.fileRegistry.updateOne({ _id: row._id }, {
			$set: { "scope.kind": "conversation", scopeKey: "conversation:c1" },
		} as never);
		const id = row._id.toHexString();
		await expect(serve(alice, id, sha("x"))).rejects.toMatchObject({ status: 404 });
		await expect(
			Promise.resolve(PRUNE({ locals: locals(alice), params: { id } } as never))
		).rejects.toMatchObject({ status: 404 });
		expect((await collections.fileRegistry.findOne({ _id: row._id }))?.versions).toHaveLength(2);
	});

	it("takes only digests the file holds, and ids that are ids", async () => {
		const row = await keep(alice, "out/a.html", [{ body: "x" }]);
		await expect(serve(alice, row._id.toHexString(), sha("other"))).rejects.toMatchObject({
			status: 404,
		});
		await expect(serve(alice, "nope", sha("x"))).rejects.toMatchObject({ status: 404 });
		await expect(serve(alice, row._id.toHexString(), "../..")).rejects.toMatchObject({
			status: 404,
		});
	});

	it("serves a page's own files by the manifest's names, and nothing else", async () => {
		const row = await keep(alice, "site/index.html", [
			{ body: "<link href=style.css>", files: { "site/style.css": "h1{}" } },
		]);
		const id = row._id.toHexString();
		const main = sha("<link href=style.css>");
		const res = await serve(alice, id, main, "?file=site/style.css");
		expect(await res.text()).toBe("h1{}");
		expect(res.headers.get("content-disposition")).toContain('filename="style.css"');
		// a name the manifest does not hold is not a path to anything else of the owner's
		await expect(serve(alice, id, main, "?file=site/other.css")).rejects.toMatchObject({
			status: 404,
		});
		await expect(serve(alice, id, main, "?file=../../etc/passwd")).rejects.toMatchObject({
			status: 404,
		});
		await expect(serve(bob, id, main, "?file=site/style.css")).rejects.toMatchObject({
			status: 404,
		});
	});

	it("says the copy is gone when its bytes are", async () => {
		const row = await keep(alice, "out/a.html", [{ body: "x" }]);
		await removeBlobs();
		await expect(serve(alice, row._id.toHexString(), sha("x"))).rejects.toMatchObject({
			status: 404,
		});
	});
});

describe("delete older versions", () => {
	const prune = (userId: ObjectId | null, id: string) =>
		Promise.resolve(PRUNE({ locals: locals(userId), params: { id } } as never));

	it("keeps the latest version and releases the bytes of the others", async () => {
		const row = await keep(alice, "out/a.html", [
			{ body: "one" },
			{ body: "two", callId: "call_2" },
			{ body: "three", callId: "call_3" },
		]);
		expect(await countBlobs()).toBe(3);
		const res = await prune(alice, row._id.toHexString());
		expect(await res.json()).toEqual({ deleted: 2, keptShared: 0, kept: [sha("three")] });
		const after = await collections.fileRegistry.findOne({ _id: row._id });
		expect(after?.versions.map((v) => v.sha256)).toEqual([sha("three")]);
		expect(await countBlobs()).toBe(1);
		expect(await (await prune(alice, row._id.toHexString())).json()).toEqual({
			deleted: 0,
			keptShared: 0,
			kept: [sha("three")],
		});
	});

	it("spares a version with an active share link, as the chat does, and deletes it once the link is not active", async () => {
		const row = await keep(alice, "out/a.html", [
			{ body: "one" },
			{ body: "two" },
			{ body: "three" },
		]);
		const link = (sha256: string, over: Record<string, unknown> = {}) =>
			collections.sharedArtifacts.insertOne({
				_id: new ObjectId(),
				tokenHash: `h-${sha256.slice(0, 8)}-${Math.random()}`,
				ownerId: alice,
				ownerName: "Alice",
				conversationTitle: "Studio",
				artifactId: row._id.toHexString(),
				agent: { fileId: row._id },
				snapshot: {
					kind: "agent",
					type: "html",
					title: "a.html",
					mime: "text/html",
					size: 3,
					sha256,
				},
				audience: "anyone",
				expiresAt: null,
				revokedAt: null,
				views: 0,
				createdAt: new Date(),
				updatedAt: new Date(),
				...over,
			} as never);
		await link(sha("one"));
		const res = await prune(alice, row._id.toHexString());
		expect(await res.json()).toEqual({
			deleted: 1,
			keptShared: 1,
			kept: [sha("one"), sha("three")],
		});
		expect(await collections.sharedArtifacts.countDocuments({})).toBe(1);
		// A revoked or expired link does not hold a version.
		await collections.sharedArtifacts.updateMany({}, { $set: { revokedAt: new Date() } });
		const again = await prune(alice, row._id.toHexString());
		expect(await again.json()).toEqual({ deleted: 1, keptShared: 0, kept: [sha("three")] });
		expect(await collections.sharedArtifacts.countDocuments({})).toBe(0);
	});

	it("is the owner's alone", async () => {
		const row = await keep(alice, "out/a.html", [{ body: "one" }, { body: "two" }]);
		await expect(prune(bob, row._id.toHexString())).rejects.toMatchObject({ status: 404 });
		await expect(prune(null, row._id.toHexString())).rejects.toMatchObject({ status: 401 });
		expect(await countBlobs()).toBe(2);
	});
});

describe("POST: copy a shown file", () => {
	const body = (over: Record<string, unknown> = {}) => ({
		device: device.toHexString(),
		workspaceId: "w1",
		sessionId: "s1",
		path: "out/a.html",
		kind: "html",
		shownRevision: "r1",
		callId: "call_1",
		...over,
	});
	const post = (userId: ObjectId | null, b: unknown) =>
		Promise.resolve(
			POST({
				locals: locals(userId),
				request: new Request("http://x/api/v2/code/artifacts", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(b),
				}),
				getClientAddress: () => "127.0.0.1",
			} as never)
		);

	/** A computer that has session `s1` in workspace `w1` and a transcript with these messages. */
	const computer = (messages: unknown[], over: { workspaceId?: string; known?: boolean } = {}) => {
		world.link = {
			sessionGet: async ({ sessionId }: { sessionId: string }) => {
				if (over.known === false || sessionId !== "s1")
					throw new OpError("not_found", "no such session");
				return { session: { workspaceId: over.workspaceId ?? "w1" } };
			},
			sessionSync: async () => ({
				epoch: "e",
				seq: 1,
				snapshot: { messages, permissions: [], status: "idle", usage: null, todos: [] },
			}),
		} as never;
	};
	const shown = (callId: string, path: string, kind = "html") => ({
		message: { id: "m1", role: "assistant" },
		parts: [
			{
				type: "tool",
				id: "p1",
				messageId: "m1",
				role: "assistant",
				callId,
				tool: "show_user",
				status: "completed",
				input: {},
				presented: { path, kind, size: 5, revision: "r1" },
			},
		],
	});

	it("refuses what is not a plain relative path, or the caller's own computer", async () => {
		await pair();
		for (const bad of [
			{ path: "/etc/passwd" },
			{ path: "../x" },
			{ path: "a//b" },
			{ path: "a\\b" },
			{ callId: "" },
			{ sources: "x" },
		]) {
			await expect(post(alice, body(bad))).rejects.toMatchObject({ status: 400 });
		}
		await expect(post(bob, body())).rejects.toMatchObject({ status: 404 });
		await expect(post(null, body())).rejects.toMatchObject({ status: 401 });
	});

	it("answers that the file stays a reference when the machine cannot be reached, keeping nothing", async () => {
		await pair();
		world.link = {
			sessionGet: async () => {
				throw new OpError("unavailable", "This machine is not connected.");
			},
		} as never;
		const res = await post(alice, body());
		expect(await res.json()).toEqual({ copied: false, reason: "unavailable" });
		expect(await collections.fileRegistry.countDocuments({})).toBe(0);
		expect(await collections.fileScopeUsage.countDocuments({})).toBe(0);
	});

	it("refuses a file the computer's transcript does not show for that call, in that session", async () => {
		await pair();
		computer([shown("call_1", "out/a.html")]);
		// a path that was never shown, a call that was never made, a made-up session, another workspace
		for (const bad of [
			{ path: "out/other.html" },
			{ callId: "call_9" },
			{ sessionId: "made-up" },
			{ workspaceId: "w2" },
		]) {
			await expect(post(alice, body(bad))).rejects.toMatchObject({ status: 404 });
		}
		computer([shown("call_1", "out/a.html")], { known: false });
		await expect(post(alice, body())).rejects.toMatchObject({ status: 404 });
		expect(await collections.fileRegistry.countDocuments({})).toBe(0);
		expect(await collections.fileScopeUsage.countDocuments({})).toBe(0);
	});

	it("takes the kind from the transcript, not from the request", async () => {
		await pair();
		// shown as a plain file: not a kind that is copied, whatever the request would say
		computer([shown("call_1", "out/data.zip", "file")]);
		expect(
			await (await post(alice, { ...body({ path: "out/data.zip" }), kind: "html" })).json()
		).toEqual({ copied: false, reason: "unsupported" });
	});

	it("keeps no copy when the machine's files policy is off", async () => {
		await pair(alice, { policy: { files: "off" } });
		expect(await (await post(alice, body())).json()).toEqual({
			copied: false,
			reason: "unavailable",
		});
	});

	it("says a shown file that is not a kind that is copied is not", async () => {
		await pair();
		computer([shown("call_1", "out/data.zip", "file")]);
		expect(await (await post(alice, body({ path: "out/data.zip" }))).json()).toEqual({
			copied: false,
			reason: "unsupported",
		});
	});
});
