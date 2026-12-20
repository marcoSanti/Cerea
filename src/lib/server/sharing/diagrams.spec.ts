import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const config: Record<string, string | undefined> = {};
vi.mock("#lib/server/config.ts", () => ({ config }));

const renderDiagramPictures = vi.fn();
vi.mock("#lib/server/documents/mermaidRender.ts", async () => {
	const actual = await vi.importActual<typeof import("#lib/server/documents/mermaidRender.ts")>(
		"#lib/server/documents/mermaidRender.ts"
	);
	return { ...actual, renderDiagramPictures };
});

const { sharedDiagrams } = await import("./diagrams");
const { viewerPage } = await import("./pages");

const PNG = Buffer.from("png-bytes");
const flow = "graph TD\n  A --> B";
const markdown = `# Plan\n\n\`\`\`mermaid\n${flow}\n\`\`\`\n\n\`\`\`mermaid\ngraph TD\n  broken -->> ((\n\`\`\`\n`;

beforeEach(() => {
	renderDiagramPictures.mockReset();
	config.PLAYWRIGHT_WS_ENDPOINT = "ws://renderer:3000/";
});

function share(content: string) {
	return {
		_id: new ObjectId(),
		tokenHash: "x",
		ownerId: "u",
		ownerName: "Ann",
		conversationId: new ObjectId(),
		conversationTitle: "Chat",
		artifactId: "plan",
		snapshot: { kind: "text", type: "markdown", title: "Plan", version: 1, content },
		audience: "anyone",
		expiresAt: null,
		revokedAt: null,
		views: 0,
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never;
}

describe("the diagrams of a shared document", () => {
	it("draws each distinct diagram once and remembers it by its source", async () => {
		renderDiagramPictures.mockResolvedValue([
			{ ok: true, png: PNG, width: 1, height: 1 },
			{ ok: false, error: "Parse error" },
		]);
		const first = await sharedDiagrams(markdown);
		expect([...first.keys()]).toEqual([flow]);
		expect(first.get(flow)).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
		// the drawn one is cached; only the broken one is asked for again
		renderDiagramPictures.mockResolvedValue([{ ok: false, error: "Parse error" }]);
		const second = await sharedDiagrams(markdown);
		expect([...second.keys()]).toEqual([flow]);
		expect(renderDiagramPictures).toHaveBeenLastCalledWith(["graph TD\n  broken -->> (("]);
	});

	it("is empty, asking for nothing, when no renderer is deployed or it fails", async () => {
		config.PLAYWRIGHT_WS_ENDPOINT = "";
		expect((await sharedDiagrams(markdown)).size).toBe(0);
		expect(renderDiagramPictures).not.toHaveBeenCalled();
		config.PLAYWRIGHT_WS_ENDPOINT = "ws://renderer:3000/";
		renderDiagramPictures.mockRejectedValue(new Error("down"));
		expect((await sharedDiagrams(`\`\`\`mermaid\ngraph LR\n  X --> Y\n\`\`\`\n`)).size).toBe(0);
	});

	it("the viewer page shows a drawn diagram as a picture described by its source, and the rest as code", () => {
		const url = `data:image/png;base64,${PNG.toString("base64")}`;
		const { html, csp } = viewerPage(
			share(markdown),
			"/s/x/file/plan.md",
			"en",
			new Map([[flow, url]])
		);
		expect(html).toContain(`<img src="${url}" alt="graph TD A --&gt; B">`);
		expect(html).toMatch(/<pre><code>graph TD\n {2}broken/);
		expect(html).toContain("<pre><code>");
		expect(csp).toContain("img-src data:");
		expect(csp).toContain("script-src 'none'");
	});

	it("the viewer page without drawings is the code as before", () => {
		const { html } = viewerPage(share(markdown), "/s/x/file/plan.md", "en");
		expect(html).not.toContain("<img");
		expect(html).toContain("graph TD");
	});
});
