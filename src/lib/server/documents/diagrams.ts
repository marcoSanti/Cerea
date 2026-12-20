/**
 * Mermaid diagrams of a native document for its exports (C273: the exports handle every feature the
 * editor offers). A ```mermaid fence is drawn by `mermaidRender.ts` and put back as a picture whose
 * description (Word's alt text, the PDF page's `alt`) is the diagram's source; the pictures then go the
 * way every picture goes (`nativeExport.ts`). A diagram that cannot be drawn, or that comes with no
 * renderer deployed, stays a code block with its source, and the export's notes say so.
 */
import { isMermaidLanguage } from "#lib/utils/mermaid/config.ts";
import {
	DiagramRendererUnavailable,
	MAX_DIAGRAMS,
	isDiagramRendererConfigured,
	renderDiagramPictures,
	type DiagramPicture,
} from "#lib/server/documents/mermaidRender.ts";

export interface MermaidFence {
	/** First and last line (inclusive) of the fence, in `markdown.split("\n")`. */
	start: number;
	end: number;
	source: string;
}

const OPEN = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;

/** The closed ```mermaid fences of a Markdown text, in order (an unclosed fence runs to the end and is not one). */
export function mermaidFences(markdown: string): MermaidFence[] {
	const lines = markdown.split("\n");
	const found: MermaidFence[] = [];
	for (let i = 0; i < lines.length; i++) {
		const open = OPEN.exec(lines[i].replace(/\r$/, ""));
		if (!open) continue;
		const fence = open[2];
		let end = -1;
		for (let j = i + 1; j < lines.length; j++) {
			const t = lines[j].replace(/\r$/, "").trim();
			if (t.length >= fence.length && [...t].every((c) => c === fence[0])) {
				end = j;
				break;
			}
		}
		if (end < 0) break;
		if (isMermaidLanguage(open[3])) {
			found.push({ start: i, end, source: lines.slice(i + 1, end).join("\n") });
		}
		i = end;
	}
	return found;
}

/** The longest description a picture takes in the document service (300 characters, with room to spare). */
const MAX_ALT = 280;

/** The source as one line of plain words, safe inside `![...]`. */
export function diagramAlt(source: string): string {
	const flat = source.replace(/\s+/g, " ").replace(/\[/g, "(").replace(/\]/g, ")").trim();
	const text = `Diagram: ${flat}`;
	return text.length > MAX_ALT ? `${text.slice(0, MAX_ALT - 1)}…` : text;
}

export interface DiagramRender {
	markdown: string;
	/** What could not be done exactly, for the export's notes. */
	notes: string[];
}

export type DiagramRenderer = (sources: string[]) => Promise<DiagramPicture[]>;

/**
 * `markdown` with every mermaid fence drawn as a picture where it can be. `pictureCount` is how many
 * pictures the document already has (a converter takes 20 in all). `render` is the renderer (a stand-in in
 * tests); by default the boxed browser, and none configured means the fences stay as they are.
 */
export async function embedDiagrams(
	markdown: string,
	options: { pictureCount?: number; render?: DiagramRenderer } = {}
): Promise<DiagramRender> {
	const fences = mermaidFences(markdown);
	if (fences.length === 0) return { markdown, notes: [] };
	const render = options.render ?? renderDiagramPictures;
	if (!options.render && !isDiagramRendererConfigured()) {
		return {
			markdown,
			notes: [
				`${fences.length === 1 ? "A diagram is" : `${fences.length} diagrams are`} shown as source: ` +
					"this deployment has no page renderer to draw diagrams with (the stack's `fetch` profile).",
			],
		};
	}
	const room = Math.max(0, MAX_DIAGRAMS - (options.pictureCount ?? 0));
	const drawable = fences.slice(0, room);
	const notes: string[] = [];
	let pictures: DiagramPicture[] = [];
	try {
		pictures = await render(drawable.map((f) => f.source));
	} catch (err) {
		const why = err instanceof DiagramRendererUnavailable ? err.message : "The renderer failed";
		return {
			markdown,
			notes: [
				`${fences.length === 1 ? "A diagram is" : `${fences.length} diagrams are`} shown as source: ${why.replace(/\.$/, "")}.`,
			],
		};
	}
	const lines = markdown.split("\n");
	// From the last fence to the first, so the line numbers of the earlier ones stay true.
	for (let k = fences.length - 1; k >= 0; k--) {
		const fence = fences[k];
		const picture = pictures[k];
		const number = k + 1;
		if (!picture) {
			notes.unshift(
				`Diagram ${number} is shown as source: a document takes at most ${MAX_DIAGRAMS} pictures and diagrams.`
			);
			continue;
		}
		if (!picture.ok) {
			notes.unshift(
				`Diagram ${number} is shown as source: it could not be drawn${picture.error ? ` (${picture.error})` : ""}.`
			);
			continue;
		}
		const url = `data:image/png;base64,${picture.png.toString("base64")}`;
		lines.splice(
			fence.start,
			fence.end - fence.start + 1,
			"",
			`![${diagramAlt(fence.source)}](${url})`,
			""
		);
	}
	return { markdown: lines.join("\n"), notes };
}
