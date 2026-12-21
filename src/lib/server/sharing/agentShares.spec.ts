/* eslint-disable @typescript-eslint/no-non-null-assertion -- specs assert presence first */
/**
 * Share links to a file an agent showed (ADR 0150 item 3): making one from the copy in the file
 * registry (owner only, the version must exist, the admin switch governs), what a viewer is served
 * (a page re-bundled from its kept files under the chat's sandbox, a file as a download), and the
 * links stopping the moment the copy is deleted, by every delete path and, failing closed, at
 * view time even if a path missed its clean-up.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { RequestHandler } from "@sveltejs/kit";

vi.mock("#lib/server/config.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#lib/server/config.ts")>();
	return {
		...actual,
		config: new Proxy(actual.config, {
			get: (t, k) => (k === "CODE_AGENTS_ENABLED" ? "true" : Reflect.get(t, k)),
		}),
	};
});

import { collections, ready } from "#lib/server/database.ts";
import { putContentBlob } from "#lib/server/blobs/contentAddressed.ts";
import { countBlobs, removeBlobs } from "#lib/server/blobs/testing.ts";
import {
	deleteDeviceScopes,
	deleteFile,
	deleteScope,
	deleteVersions,
	eraseFileRegistry,
	mergeFileRegistry,
	MAX_VERSIONS_PER_FILE,
	registerVersion,
} from "#lib/server/transfer/fileRegistry.ts";
import type { FileScope, FileVersion } from "#lib/types/FileRegistry.ts";
import { cleanupTestData, createTestUser } from "#lib/server/api/__tests__/testHelpers.ts";
import { testRequest } from "#lib/server/__tests__/testRequest.ts";
import { forgetSharingSettingsCache, setSharingEnabled } from "./settings";
import { resetShareRateLimit } from "./rateLimit";
import { createAgentShare, findViewableShare, ShareError, updateShare } from "./shares";
import { POST as SHARES_POST } from "../../../routes/api/v2/shares/+server";
import { GET as PAGE_ROUTE } from "../../../routes/s/[token]/+server";
import { GET as DOC_ROUTE } from "../../../routes/s/[token]/doc/+server";
import { GET as FILE_ROUTE } from "../../../routes/s/[token]/file/[...name]/+server";

const general = (handler: unknown) => handler as RequestHandler;
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const device = new ObjectId();
const scope = (sessionId = "s1"): FileScope => ({
	kind: "agentSession",
	deviceId: device.toHexString(),
	sessionId,
});

beforeAll(async () => {
	await ready;
	await collections.blobStore.ensureIndexes();
}, 30000);

afterEach(async () => {
	resetShareRateLimit();
	await removeBlobs();
	await collections.fileRegistry.deleteMany({});
	await collections.fileScopeUsage.deleteMany({});
	await collections.agentScopeMissing.deleteMany({});
	await collections.codeDevices.deleteMany({});
	await collections.sharedArtifacts.deleteMany({});
	await collections.shareSettings.deleteMany({});
	forgetSharingSettingsCache();
	await cleanupTestData();
});

type Owner = Awaited<ReturnType<typeof createTestUser>>;

/** A copy of a shown file: the registry's row and blobs, as the copy route leaves them. */
async function keep(
	owner: Owner,
	path: string,
	versions: {
		body: string | Buffer;
		files?: Record<string, string>;
		turn?: string;
		mime?: string;
	}[],
	sessionId = "s1"
) {
	for (const v of versions) {
		await putContentBlob(collections.blobStore, owner.user._id, Buffer.from(v.body));
		const files = [];
		for (const [relPath, body] of Object.entries(v.files ?? {})) {
			await putContentBlob(collections.blobStore, owner.user._id, Buffer.from(body));
			files.push({ relPath, sha256: sha(body), size: body.length });
		}
		const version: FileVersion = {
			sha256: sha(v.body),
			size: v.body.length,
			mime: v.mime ?? "text/markdown",
			author: "agent",
			at: new Date(),
			...(v.turn ? { turn: v.turn } : {}),
			...(files.length ? { files } : {}),
		};
		await registerVersion({
			userId: owner.user._id,
			scope: scope(sessionId),
			path,
			provenance: { kind: "upload" },
			version,
			replaceSameTurn: true,
		});
	}
	return (await collections.fileRegistry.findOne({ userId: owner.user._id, path }))!;
}

const share = (owner: Owner, file: { _id: ObjectId }, body: string, type = "markdown") =>
	createAgentShare(owner.user, {
		fileId: file._id,
		sha256: sha(body),
		type,
		audience: "anyone",
	});

const tokenOf = (made: { token: string }) => made.token;
const shareCount = () => collections.sharedArtifacts.countDocuments({});

describe("making a link to an agent's copy", () => {
	it("pins the version, labels it with the computer and lists it as an agent link", async () => {
		const owner = await createTestUser();
		await collections.codeDevices.insertOne({
			_id: device,
			userId: owner.user._id,
			machineId: "m",
			name: "Studio",
			status: "paired",
		} as never);
		const file = await keep(owner, "out/notes.md", [{ body: "# one" }, { body: "# two" }]);
		const made = await share(owner, file, "# one");
		expect(made.listing).toMatchObject({
			source: "agent",
			title: "notes.md",
			type: "markdown",
			kind: "text",
			version: 1,
			conversationTitle: "Studio",
			artifactId: file._id.toHexString(),
		});
		expect(made.listing.conversationId).toBeUndefined();
		const viewed = await findViewableShare(tokenOf(made));
		expect(viewed?.snapshot).toMatchObject({ kind: "text", type: "markdown", content: "# one" });
		// "Update to latest version" follows the copy's newest version.
		await updateShare(owner.user, new ObjectId(made.id), { toLatest: true });
		expect((await findViewableShare(tokenOf(made)))?.snapshot).toMatchObject({
			content: "# two",
			version: 2,
		});
	});

	it("is for the owner's own copy only, and a 404 says nothing more", async () => {
		const owner = await createTestUser();
		const stranger = await createTestUser();
		const file = await keep(owner, "out/notes.md", [{ body: "# one" }]);
		await expect(share(stranger, file, "# one")).rejects.toMatchObject({ status: 404 });
		// A version that does not exist, and a kind the path cannot be shared as.
		await expect(
			createAgentShare(owner.user, { fileId: file._id, sha256: sha("nope"), type: "markdown" })
		).rejects.toMatchObject({ status: 404 });
		await expect(share(owner, file, "# one", "file")).rejects.toMatchObject({ status: 404 });
		await expect(share(owner, file, "# one", "bogus")).rejects.toMatchObject({ status: 404 });
		expect(await shareCount()).toBe(0);
	});

	it("refuses when the administrator has turned sharing off, and the links stop resolving", async () => {
		const owner = await createTestUser();
		const file = await keep(owner, "out/notes.md", [{ body: "# one" }]);
		const made = await share(owner, file, "# one");
		await setSharingEnabled(false);
		await expect(share(owner, file, "# one")).rejects.toMatchObject({ status: 403 });
		expect(await findViewableShare(tokenOf(made))).toBeNull();
		await setSharingEnabled(true);
		expect(await findViewableShare(tokenOf(made))).not.toBeNull();
	});

	it("allows one live link per copied file, as the chat allows one per artifact", async () => {
		const owner = await createTestUser();
		const file = await keep(owner, "out/notes.md", [{ body: "# one" }, { body: "# two" }]);
		await share(owner, file, "# one");
		await expect(share(owner, file, "# two")).rejects.toBeInstanceOf(ShareError);
		await expect(share(owner, file, "# two")).rejects.toMatchObject({ status: 409 });
	});
});

describe("the POST route", () => {
	const post = (owner: Owner, body: unknown) =>
		testRequest(general(SHARES_POST), {
			path: "/api/v2/shares",
			method: "POST",
			locals: owner.locals,
			body: JSON.stringify(body),
			headers: { "content-type": "application/json" },
		});

	it("makes the owner's link, 404s for another user, and 403s with the switch off", async () => {
		const owner = await createTestUser();
		const stranger = await createTestUser();
		const file = await keep(owner, "out/notes.md", [{ body: "# one" }]);
		const body = {
			kind: "agent",
			fileId: file._id.toHexString(),
			sha256: sha("# one"),
			type: "markdown",
		};
		const other = await post(stranger, body);
		expect(other.status).toBe(404);
		const ok = await post(owner, body);
		expect(ok.status).toBe(201);
		const made = await ok.json();
		expect(made.share).toMatchObject({ source: "agent", title: "notes.md" });
		expect(made.url).toMatch(/\/s\/[A-Za-z0-9_-]{22}$/);
		await collections.sharedArtifacts.deleteMany({});
		await setSharingEnabled(false);
		expect((await post(owner, body)).status).toBe(403);
	});

	it("needs a real registry id and a digest", async () => {
		const owner = await createTestUser();
		expect(
			(await post(owner, { kind: "agent", fileId: "x", sha256: sha("a"), type: "code" })).status
		).toBe(400);
		expect(
			(
				await post(owner, {
					kind: "agent",
					fileId: new ObjectId().toHexString(),
					sha256: "x",
					type: "code",
				})
			).status
		).toBe(400);
	});
});

describe("what a viewer is served", () => {
	const page = (token: string) =>
		testRequest(general(PAGE_ROUTE), {
			path: `/s/${token}`,
			routeId: "/s/[token]",
			params: { token },
		});
	const doc = (token: string) =>
		testRequest(general(DOC_ROUTE), {
			path: `/s/${token}/doc`,
			routeId: "/s/[token]/doc",
			params: { token },
		});
	const file = (token: string, name: string) =>
		testRequest(general(FILE_ROUTE), {
			path: `/s/${token}/file/${encodeURIComponent(name)}`,
			routeId: "/s/[token]/file/[...name]",
			params: { token, name },
		});

	it("re-bundles a page from the files kept with it, in the chat's sandbox", async () => {
		const owner = await createTestUser();
		const html =
			'<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Hi</h1><img src="logo.svg"></body></html>';
		const kept = await keep(owner, "site/index.html", [
			{
				body: html,
				mime: "text/html",
				files: { "site/style.css": "h1{color:rgb(1,2,3)}", "site/logo.svg": "<svg/>" },
			},
		]);
		const made = await share(owner, kept, html, "html");
		const viewed = await findViewableShare(tokenOf(made));
		const content = viewed?.snapshot.kind === "text" ? viewed.snapshot.content : "";
		expect(content).toContain("rgb(1,2,3)");
		expect(content).toContain("data:image/svg+xml;base64,");
		expect(content).not.toContain('href="style.css"');
		const wrapper = await page(made.token);
		expect(wrapper.status).toBe(200);
		expect(await wrapper.text()).toContain('sandbox="allow-scripts"');
		const framed = await doc(made.token);
		expect(framed.status).toBe(200);
		expect(framed.headers.get("content-security-policy")).toBe("sandbox allow-scripts");
		expect(await framed.text()).toContain("rgb(1,2,3)");
	});

	it("serves a Markdown copy in the read-only viewer, with a download of the copy", async () => {
		const owner = await createTestUser();
		const kept = await keep(owner, "out/notes.md", [{ body: "# Hello" }]);
		const made = await share(owner, kept, "# Hello");
		const res = await page(made.token);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("Hello");
		const dl = await file(made.token, "notes.md");
		expect(dl.status).toBe(200);
		expect(dl.headers.get("content-disposition")).toContain("attachment");
	});

	it("serves an Office, PDF or image copy as a download, from the owner's blob", async () => {
		const owner = await createTestUser();
		const bytes = Buffer.from("%PDF-1.4 fake");
		const kept = await keep(owner, "out/report.pdf", [{ body: bytes, mime: "application/pdf" }]);
		const made = await createAgentShare(owner.user, {
			fileId: kept._id,
			sha256: sha(bytes),
			type: "file",
			audience: "anyone",
		});
		expect(made.listing).toMatchObject({ kind: "file", type: "application/pdf" });
		const res = await file(made.token, "report.pdf");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/pdf");
		expect(res.headers.get("content-security-policy")).toContain("sandbox");
		expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
	});
});

describe("the link stops working when the copy is deleted", () => {
	async function linked(...bodies: string[]) {
		const owner = await createTestUser();
		const file = await keep(
			owner,
			"out/notes.md",
			bodies.map((body) => ({ body }))
		);
		const links = [];
		// One link per file is the rule, so the pinned versions are tried one file at a time.
		links.push(await share(owner, file, bodies[0]));
		return { owner, file, link: links[0] };
	}
	const gone = async (token: string) => {
		expect(await findViewableShare(token)).toBeNull();
		const res = await testRequest(general(PAGE_ROUTE), {
			path: `/s/${token}`,
			routeId: "/s/[token]",
			params: { token },
		});
		expect(res.status).toBe(404);
	};

	it("deleteVersions: the deleted version's link goes, the others' stay", async () => {
		const { owner, file, link } = await linked("# one", "# two");
		await deleteVersions(owner.user._id, file._id, [sha("# two")]);
		expect(await findViewableShare(link.token)).not.toBeNull();
		await deleteVersions(owner.user._id, file._id, [sha("# one")]);
		// The entry went with its last version.
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("deleteVersions of the pinned older version", async () => {
		const { owner, file, link } = await linked("# one", "# two");
		await deleteVersions(owner.user._id, file._id, [sha("# one")]);
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("deleteFile", async () => {
		const { owner, file, link } = await linked("# one");
		await deleteFile(owner.user._id, file._id);
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("deleteScope (the session was deleted) and only that session's links", async () => {
		const owner = await createTestUser();
		const a = await keep(owner, "out/a.md", [{ body: "# a" }], "s1");
		const b = await keep(owner, "out/b.md", [{ body: "# b" }], "s2");
		const la = await share(owner, a, "# a");
		const lb = await share(owner, b, "# b");
		await deleteScope(owner.user._id, scope("s1"));
		await gone(la.token);
		expect(await findViewableShare(lb.token)).not.toBeNull();
		expect(await shareCount()).toBe(1);
	});

	it("deleteDeviceScopes (the computer was removed)", async () => {
		const { owner, link } = await linked("# one");
		await deleteDeviceScopes(owner.user._id, device.toHexString());
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("erasure of the account", async () => {
		const { owner, link } = await linked("# one");
		await eraseFileRegistry(owner.user._id);
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("a merge that folds the entry into the target's own", async () => {
		const stray = await createTestUser();
		const target = await createTestUser();
		const theirs = await keep(stray, "out/notes.md", [{ body: "# stray" }]);
		await keep(target, "out/notes.md", [{ body: "# target" }]);
		const link = await share(stray, theirs, "# stray");
		await mergeFileRegistry(stray.user._id, target.user._id);
		// The accounts' own merge moves the link row with its owner; the entry it points at is gone.
		await collections.sharedArtifacts.updateMany(
			{ ownerId: stray.user._id },
			{ $set: { ownerId: target.user._id } }
		);
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("a merge that moves the entry keeps the link working under the new owner", async () => {
		const stray = await createTestUser();
		const target = await createTestUser();
		const file = await keep(stray, "out/notes.md", [{ body: "# stray" }]);
		const link = await share(stray, file, "# stray");
		await mergeFileRegistry(stray.user._id, target.user._id);
		await collections.sharedArtifacts.updateMany(
			{ ownerId: stray.user._id },
			{ $set: { ownerId: target.user._id } }
		);
		expect((await findViewableShare(link.token))?.snapshot).toMatchObject({ content: "# stray" });
	});

	it("a version dropped to keep the newest 20 takes its link with it", async () => {
		const owner = await createTestUser();
		const bodies = Array.from({ length: MAX_VERSIONS_PER_FILE + 1 }, (_, i) => `# v${i}`);
		const file = await keep(owner, "out/notes.md", [{ body: bodies[0] }]);
		const link = await share(owner, file, bodies[0]);
		await keep(
			owner,
			"out/notes.md",
			bodies.slice(1).map((body) => ({ body }))
		);
		await gone(link.token);
		expect(await shareCount()).toBe(0);
	});

	it("a version replaced in its own turn hands its link to the new one", async () => {
		const owner = await createTestUser();
		const file = await keep(owner, "out/notes.md", [{ body: "# draft", turn: "t1" }]);
		const link = await share(owner, file, "# draft");
		await keep(owner, "out/notes.md", [{ body: "# final", turn: "t1" }]);
		expect((await findViewableShare(link.token))?.snapshot).toMatchObject({ content: "# final" });
		expect(await shareCount()).toBe(1);
	});

	it("fails closed at view time even if a delete path missed its clean-up", async () => {
		const { owner, file, link } = await linked("# one");
		// Remove the registry row without the helpers: the row stays, the link still 404s.
		await collections.fileRegistry.deleteOne({ _id: file._id });
		expect(await shareCount()).toBe(1);
		await gone(link.token);
		// And a version swapped out of the row.
		const again = await keep(owner, "out/notes.md", [{ body: "# one" }]);
		await collections.sharedArtifacts.updateOne(
			{ _id: new ObjectId(link.id) },
			{ $set: { "agent.fileId": again._id, "snapshot.sha256": sha("# other") } }
		);
		await gone(link.token);
	});

	it("releases the bytes too: nothing is left of a deleted copy", async () => {
		const { owner, file } = await linked("# one");
		await deleteFile(owner.user._id, file._id);
		expect(await countBlobs()).toBe(0);
	});
});
