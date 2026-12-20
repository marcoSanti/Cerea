import {
	artifactOpKey,
	isHtmlDeck,
	type ArtifactRegistry,
	type ArtifactVersion,
} from "#lib/utils/artifacts.ts";
import {
	artifactKindOfPresented,
	presentedCodeLanguage,
	presentedName,
	type PresentedFile,
} from "#lib/utils/presentedFile.ts";
import type { NotLoaded } from "#lib/utils/pageBundle.ts";

/**
 * What Cerea knows about a shown file right now, read from the computer: its
 * state and, for a page or document, its current text. `revision` is the one
 * on disk now (not the one the agent showed).
 */
export interface PresentedLive {
	state: "ok" | "gone" | "error";
	revision?: string;
	/** The current text of a shown text file once read: the file as it is. */
	text?: string;
	/** For a page (html, or an html deck): `text` bundled with the files it names, once opened. */
	previewHtml?: string;
	/** Files a page names that were not bundled into `text` (ADR 0150 item 2). */
	notLoaded?: NotLoaded[];
}

/** The artifact identifier of a shown file: one per path, whatever the call. */
export const presentedIdentifier = (path: string) => `show:${path}`;

/** The key of a shown file's card in the registry (the call, not the path). */
export const presentedCardKey = (callId: string) => artifactOpKey(`presented:${callId}`, 0);

/**
 * The chat's artifact registry for the files an agent showed, so the chat's own
 * `ArtifactCard` and `ArtifactPanel` render them unchanged. One artifact (one
 * version) per path: the version IS the file, as it is on the computer now. A
 * file shown twice is one artifact; its cards point at it, and when the file
 * is no longer the revision the latest call showed, it says "changed since"
 * and the panel shows the current file. The version's content is the file as
 * it is; a page's bundled form is `previewContent`, for the preview alone. Every kind the chat shows as an
 * artifact (html, svg, markdown, csv, mermaid, react, code, slides) is here;
 * images, pdfs and other files are file cards with no panel.
 */
export function buildPresentedRegistry(
	shown: PresentedFile[],
	live: Record<string, PresentedLive | undefined>
): ArtifactRegistry {
	const registry: ArtifactRegistry = { artifacts: new Map(), byMessageOp: new Map() };
	// The latest call per path names the artifact and sets the revision "shown".
	const latest = new Map<string, PresentedFile>();
	for (const p of shown) if (artifactKindOfPresented(p.kind)) latest.set(p.path, p);
	for (const [path, p] of latest) {
		const type = artifactKindOfPresented(p.kind);
		if (!type) continue;
		const now = live[path];
		const identifier = presentedIdentifier(path);
		const loaded = now?.text !== undefined;
		const settled = loaded || now?.state === "gone" || now?.state === "error";
		const changed =
			now?.state === "ok" && now.revision !== undefined && now.revision !== p.revision;
		const content = now?.text ?? "";
		// A page previews bundled with its files; until that is done the preview is blank rather
		// than a flash of the page with none of them. The source stays the file as it is.
		const isPage = type === "html" || (type === "slides" && isHtmlDeck(content));
		const previewContent = isPage && loaded ? (now?.previewHtml ?? "") : undefined;
		const version: ArtifactVersion = {
			identifier,
			type,
			title: presentedName(p),
			...(type === "code" ? { language: presentedCodeLanguage(path) } : {}),
			content,
			...(previewContent !== undefined ? { previewContent } : {}),
			complete: settled || now === undefined,
			op: "create",
			version: 1,
			messageId: `presented:${p.callId}`,
			presented: {
				path,
				...(now?.state === "gone"
					? { state: "gone" as const }
					: now?.state === "error"
						? { state: "error" as const }
						: changed
							? { state: "changed" as const }
							: {}),
				...(now?.notLoaded?.length ? { notLoaded: now.notLoaded.map((n) => n.ref) } : {}),
			},
		};
		registry.artifacts.set(identifier, { identifier, versions: [version] });
	}
	for (const p of shown) {
		if (!artifactKindOfPresented(p.kind)) continue;
		registry.byMessageOp.set(presentedCardKey(p.callId), {
			identifier: presentedIdentifier(p.path),
			version: 1,
		});
	}
	return registry;
}
