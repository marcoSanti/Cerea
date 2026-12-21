/**
 * Share links to a file an agent showed (ADR 0150 item 3): the link points into the file registry
 * (`SharedArtifact.agent.fileId`) at one version, by its digest, and keeps no copy of the bytes.
 *
 * Two rules hold the design:
 * - **Fail closed.** Every view looks the version up again, under the link's owner. A version, a
 *   file, a session or an account that is gone resolves to nothing, so the viewer gets the same
 *   404 as for any link that does not exist. The delete paths of the registry also delete the rows
 *   (`agentShares.ts`); this lookup is what makes a missed one harmless.
 * - **Same viewer.** What a viewer is served is an equivalent chat snapshot: text for a page,
 *   Markdown, a table or source, a file for Office, PDF and images. A page is bundled again from
 *   the files kept with the version, here with the same bundler the panel uses, and then goes
 *   through the one sandboxed document and CSP of the chat's links.
 */
import { ObjectId } from "mongodb";
import { parseHTML } from "linkedom";

import { collections } from "#lib/server/database.ts";
import { CAS_BUCKET, findContentBlob } from "#lib/server/blobs/contentAddressed.ts";
import { MANIFEST_MAX_BYTES } from "#lib/types/FileRegistry.ts";
import type { FileVersion, RegisteredFile } from "#lib/types/FileRegistry.ts";
import type { SharedArtifact, SharedSnapshot, ViewableShare } from "#lib/types/SharedArtifact.ts";
import { copyClassOf, isPageKind } from "#lib/utils/agentCopy.ts";
import { isHtmlDeck, type ArtifactKind } from "#lib/utils/artifacts.ts";
import { bundlePage, PageFileTooLarge } from "#lib/utils/pageBundle.ts";
import { presentedCodeLanguage } from "#lib/utils/presentedFile.ts";
import { logger } from "#lib/server/logger.ts";

const TEXT_ARTIFACT_KINDS: readonly string[] = [
	"html",
	"svg",
	"markdown",
	"table",
	"code",
	"mermaid",
	"react",
	"slides",
];

export type AgentSnapshot = Extract<SharedSnapshot, { kind: "agent" }>;

/** The file name a link carries: the last segment of the shown path. */
const nameOf = (path: string) => path.split("/").pop() || path;

/** The kind a copy of this path may be shared as, or null when the path is not one Cerea kept. */
export function shareableType(path: string, type: string): ArtifactKind | "file" | null {
	const klass = copyClassOf(path, type === "table" ? "csv" : type);
	if (klass === null) return null;
	if (klass === "text") return TEXT_ARTIFACT_KINDS.includes(type) ? (type as ArtifactKind) : null;
	// Office, PDF and images are files, whatever the caller calls them.
	return type === "file" ? "file" : null;
}

/** The entry and version a link names, when the owner has them: an agent session's copy. */
export async function ownedAgentVersion(
	ownerId: ObjectId,
	fileId: ObjectId,
	sha256: string
): Promise<{ file: RegisteredFile; version: FileVersion } | null> {
	const file = await collections.fileRegistry.findOne({ _id: fileId, userId: ownerId });
	if (!file || file.scope.kind !== "agentSession") return null;
	const version = file.versions.find((v) => v.sha256 === sha256);
	return version ? { file, version } : null;
}

/** The computer's name, for "Agent on <computer>" in the owner's list of links (the list words it). */
export async function agentLabel(
	ownerId: ObjectId,
	file: Pick<RegisteredFile, "scope">
): Promise<string> {
	const deviceId = file.scope.deviceId;
	const device = ObjectId.isValid(deviceId)
		? await collections.codeDevices.findOne(
				{ _id: new ObjectId(deviceId), userId: ownerId },
				{ projection: { name: 1 } }
			)
		: null;
	return device?.name ?? "";
}

/** The frozen reference of one version, for a new link or one updated to the latest version. */
export function agentSnapshotOf(
	file: RegisteredFile,
	version: FileVersion,
	type: ArtifactKind | "file",
	versionNumber: number
): AgentSnapshot {
	return {
		kind: "agent",
		type,
		title: nameOf(file.path),
		...(type === "code" ? { language: presentedCodeLanguage(file.path) } : {}),
		mime: version.mime,
		size: version.size,
		sha256: version.sha256,
		version: versionNumber,
	};
}

async function readBlob(ownerId: ObjectId, sha256: string, max: number): Promise<Buffer | null> {
	const blob = await findContentBlob(collections.blobStore, ownerId, sha256);
	if (!blob || blob.length > max) return null;
	const chunks: Buffer[] = [];
	const stream = await collections.blobStore.open(CAS_BUCKET, blob.id);
	for await (const chunk of stream) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}

/** The page's own markup with the files kept beside it inlined, as the panel previews it. */
async function bundled(
	ownerId: ObjectId,
	file: RegisteredFile,
	version: FileVersion,
	text: string,
	deck: boolean
): Promise<string> {
	const kept = new Map((version.files ?? []).map((f) => [f.relPath, f]));
	try {
		const bundle = await bundlePage(
			text,
			file.path,
			async (path, remaining) => {
				const entry = kept.get(path);
				if (!entry) throw new Error("not kept");
				if (entry.size > remaining) throw new PageFileTooLarge();
				const bytes = await readBlob(ownerId, entry.sha256, remaining);
				if (!bytes) throw new Error("gone");
				return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			},
			{ deck, parse: (html) => parseHTML(html).document as unknown as Document }
		);
		return bundle.html;
	} catch (err) {
		// Not bundling is no reason to lose the page: it is shared as it is, like the panel does.
		logger.warn({ err }, "[share] could not bundle an agent page");
		return text;
	}
}

/**
 * The link as a viewer sees it, or null when what it points at is gone (a version, a file, a
 * session, a machine, an account). Never throws for a missing thing: null is the 404.
 */
export async function materializeAgentShare(row: SharedArtifact): Promise<ViewableShare | null> {
	const snapshot = row.snapshot;
	if (snapshot.kind !== "agent" || !row.agent) return null;
	const found = await ownedAgentVersion(row.ownerId, row.agent.fileId, snapshot.sha256);
	if (!found) return null;
	const { file, version } = found;
	// The type was checked when the link was made; a path that has stopped being shareable is a 404.
	if (shareableType(file.path, snapshot.type) !== snapshot.type) return null;
	if (snapshot.type === "file") {
		return {
			...row,
			snapshot: {
				kind: "file",
				name: nameOf(file.path),
				mime: version.mime,
				size: version.size,
				sha256: version.sha256,
				...(snapshot.version ? { version: snapshot.version } : {}),
			},
		};
	}
	const bytes = await readBlob(row.ownerId, version.sha256, MANIFEST_MAX_BYTES);
	if (!bytes) return null;
	let content = bytes.toString("utf8");
	const isPage = snapshot.type === "html" || (snapshot.type === "slides" && isHtmlDeck(content));
	if (isPage && isPageKind(file.path, snapshot.type)) {
		content = await bundled(row.ownerId, file, version, content, snapshot.type === "slides");
	}
	return {
		...row,
		// What the download is named after (`downloadName`): the shown file's own name.
		artifactId: nameOf(file.path).replace(/\.[^.]+$/, ""),
		snapshot: {
			kind: "text",
			type: snapshot.type,
			title: snapshot.title,
			...(snapshot.language ? { language: snapshot.language } : {}),
			version: snapshot.version ?? 1,
			content,
		},
	};
}
