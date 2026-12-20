/**
 * The diagrams of a shared Markdown document. The public viewer runs no script, so a ```mermaid fence is
 * drawn here, by the same boxed browser the exports use (`documents/mermaidRender.ts`), and the page carries
 * the result as `data:` pictures. Drawn pictures are remembered by the diagram's source (a page viewed a
 * thousand times is drawn once), and where no renderer is deployed, or it is busy, the fence stays source.
 */
import { createHash } from "node:crypto";
import { mermaidFences } from "#lib/server/documents/diagrams.ts";
import {
	isDiagramRendererConfigured,
	renderDiagramPictures,
} from "#lib/server/documents/mermaidRender.ts";

/** Diagrams drawn for one page; the rest stay source. */
export const MAX_SHARED_DIAGRAMS = 10;
const CACHE_LIMIT = 100;
const cache = new Map<string, string>();

const keyOf = (source: string) => createHash("sha256").update(source).digest("hex");

/** Diagram source to `data:` picture, for the fences of `markdown` that could be drawn. */
export async function sharedDiagrams(markdown: string): Promise<Map<string, string>> {
	const found = new Map<string, string>();
	if (!isDiagramRendererConfigured()) return found;
	const sources = [...new Set(mermaidFences(markdown).map((f) => f.source))].slice(
		0,
		MAX_SHARED_DIAGRAMS
	);
	const missing: string[] = [];
	for (const source of sources) {
		const hit = cache.get(keyOf(source));
		if (hit) found.set(source, hit);
		else missing.push(source);
	}
	if (missing.length === 0) return found;
	try {
		const drawn = await renderDiagramPictures(missing);
		for (const [i, picture] of drawn.entries()) {
			if (!picture.ok) continue;
			const url = `data:image/png;base64,${picture.png.toString("base64")}`;
			if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
			cache.set(keyOf(missing[i]), url);
			found.set(missing[i], url);
		}
	} catch {
		// No renderer answering: the page shows the source.
	}
	return found;
}
