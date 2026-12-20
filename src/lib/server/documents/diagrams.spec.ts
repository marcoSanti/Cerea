import { describe, expect, it, vi } from "vitest";

vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const config: Record<string, string | undefined> = {};
vi.mock("#lib/server/config.ts", () => ({ config }));

const { diagramAlt, embedDiagrams, mermaidFences } = await import("./diagrams");
const { DiagramRendererUnavailable, MAX_DIAGRAMS } = await import("./mermaidRender");

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64"
);
const ok = { ok: true as const, png: PNG, width: 10, height: 10 };
const doc =
	"# T\n\n```mermaid\ngraph TD\n  A[Start] --> B\n```\n\ntext\n\n```js\nx\n```\n\n~~~mermaid\nsequenceDiagram\n  A->>B: hi\n~~~\n";

describe("mermaidFences", () => {
	it("finds closed mermaid fences only, with either fence character", () => {
		const found = mermaidFences(doc);
		expect(found.map((f) => f.source)).toEqual([
			"graph TD\n  A[Start] --> B",
			"sequenceDiagram\n  A->>B: hi",
		]);
	});
	it("ignores a mermaid fence inside a longer fence, an unclosed one and a title annotation case", () => {
		expect(mermaidFences("````md\n```mermaid\ngraph TD\n```\n````\n")).toEqual([]);
		expect(mermaidFences("```mermaid\ngraph TD\n")).toEqual([]);
		expect(mermaidFences("```mermaid title=x\ngraph TD\n```\n")).toHaveLength(1);
		expect(mermaidFences("```Mermaid\ngraph TD\n```\n")).toHaveLength(1);
		expect(mermaidFences("```js\nmermaid\n```\n")).toEqual([]);
	});
});

describe("diagramAlt", () => {
	it("is one line of the source, safe in an image description, and short", () => {
		expect(diagramAlt("graph TD\n  A[Start] --> B")).toBe("Diagram: graph TD A(Start) --> B");
		expect(diagramAlt("x".repeat(1000)).length).toBeLessThanOrEqual(280);
	});
});

describe("embedDiagrams", () => {
	it("replaces each fence with a picture whose description is its source, in order", async () => {
		const render = vi.fn(async (sources: string[]) => sources.map(() => ok));
		const out = await embedDiagrams(doc, { render });
		expect(render).toHaveBeenCalledWith([
			"graph TD\n  A[Start] --> B",
			"sequenceDiagram\n  A->>B: hi",
		]);
		expect(out.notes).toEqual([]);
		expect(out.markdown).not.toContain("```mermaid");
		const pictures = [...out.markdown.matchAll(/!\[(Diagram: [^\]]*)\]\(data:image\/png;base64,/g)];
		expect(pictures.map((p) => p[1])).toEqual([
			"Diagram: graph TD A(Start) --> B",
			"Diagram: sequenceDiagram A->>B: hi",
		]);
		expect(out.markdown).toContain("```js\nx\n```");
	});

	it("keeps a diagram that does not parse as source and says which and why", async () => {
		const render = async () => [ok, { ok: false as const, error: "Parse error on line 2" }];
		const out = await embedDiagrams(doc, { render });
		expect(out.markdown).toContain("~~~mermaid\nsequenceDiagram");
		expect(out.markdown).not.toContain("```mermaid");
		expect(out.notes).toEqual([
			"Diagram 2 is shown as source: it could not be drawn (Parse error on line 2).",
		]);
	});

	it("keeps every fence and says so when the renderer cannot be reached", async () => {
		const render = async () => {
			throw new DiagramRendererUnavailable("Could not reach the page renderer");
		};
		const out = await embedDiagrams(doc, { render });
		expect(out.markdown).toBe(doc);
		expect(out.notes).toEqual([
			"2 diagrams are shown as source: Could not reach the page renderer.",
		]);
	});

	it("keeps the document and says so when no renderer is deployed", async () => {
		config.PLAYWRIGHT_WS_ENDPOINT = "";
		const out = await embedDiagrams(doc);
		expect(out.markdown).toBe(doc);
		expect(out.notes[0]).toMatch(
			/2 diagrams are shown as source: this deployment has no page renderer/
		);
	});

	it("draws no more than the pictures of a document allow, and names the rest", async () => {
		const many = Array.from(
			{ length: 3 },
			(_, i) => `\`\`\`mermaid\ngraph TD\n  A${i}\n\`\`\``
		).join("\n\n");
		const render = vi.fn(async (sources: string[]) => sources.map(() => ok));
		const out = await embedDiagrams(many, { render, pictureCount: MAX_DIAGRAMS - 2 });
		expect(render.mock.calls[0][0]).toHaveLength(2);
		expect(out.markdown.match(/!\[Diagram/g)).toHaveLength(2);
		expect(out.notes).toEqual([expect.stringContaining("Diagram 3 is shown as source")]);
	});

	it("does nothing, and asks for nothing, when there is no diagram", async () => {
		const render = vi.fn();
		const out = await embedDiagrams("# Plain\n\n```js\nx\n```\n", { render });
		expect(render).not.toHaveBeenCalled();
		expect(out).toEqual({ markdown: "# Plain\n\n```js\nx\n```\n", notes: [] });
	});
});
