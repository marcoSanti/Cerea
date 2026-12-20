import MermaidDiagram from "./MermaidDiagram.svelte";
import MarkdownRenderer from "./chat/MarkdownRenderer.svelte";
import { render } from "vitest-browser-svelte";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";

const flow = "graph TD\n  A[Start] --> B[Finish]";
const sequence = "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi";

afterEach(() => document.documentElement.classList.remove("dark"));

describe("MermaidDiagram", () => {
	it("draws a flowchart and a sequence diagram as SVG", async () => {
		const a = await render(MermaidDiagram, { code: flow });
		await expect.poll(() => a.container.querySelector("svg"), { timeout: 20_000 }).not.toBeNull();
		expect(a.container.textContent).toContain("Start");
		const b = await render(MermaidDiagram, { code: sequence });
		await expect.poll(() => b.container.querySelector("svg"), { timeout: 20_000 }).not.toBeNull();
		expect(b.container.textContent).toContain("Alice");
	}, 60_000);

	it("draws with no HTML labels and no script, whatever the source says", async () => {
		const { container } = await render(MermaidDiagram, {
			code: 'graph TD\n  A["<img src=x onerror=alert(1)>"] --> B\n  click A call alert(1)',
		});
		await expect
			.poll(() => container.querySelector("[data-state]"), { timeout: 20_000 })
			.not.toBeNull();
		await expect
			.poll(() => container.querySelector("[data-state]")?.getAttribute("data-state"), {
				timeout: 20_000,
			})
			.not.toBe("drawing");
		expect(container.querySelector("foreignObject")).toBeNull();
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("script")).toBeNull();
		expect(container.innerHTML).not.toContain("onerror");
	}, 40_000);

	it("shows the source with a short reason when the diagram does not parse, never a blank", async () => {
		const { container } = await render(MermaidDiagram, { code: "graph TD\n  A -->> ((" });
		await expect.element(page.getByTestId("mermaid-diagram-error")).toBeInTheDocument();
		expect(container.textContent).toContain("This diagram could not be drawn");
		expect(container.querySelector("pre code")?.textContent).toContain("A -->> ((");
	}, 40_000);

	it("draws in the dark theme when the page is dark, and again when it changes", async () => {
		const { container } = await render(MermaidDiagram, { code: flow });
		await expect.poll(() => container.querySelector("svg"), { timeout: 20_000 }).not.toBeNull();
		const light = container.querySelector("svg")?.outerHTML ?? "";
		document.documentElement.classList.add("dark");
		await expect
			.poll(() => container.querySelector("svg")?.outerHTML, { timeout: 20_000 })
			.not.toBe(light);
		expect(container.querySelector("svg")?.outerHTML).toContain("#ccc");
	}, 60_000);
});

describe("MarkdownRenderer with diagrams", () => {
	const content = `Intro\n\n\`\`\`mermaid\n${flow}\n\`\`\`\n\n\`\`\`js\nconst a = 1;\n\`\`\`\n`;
	it("draws a mermaid fence as a diagram and leaves other code alone", async () => {
		const { container } = await render(MarkdownRenderer, { content, diagrams: true });
		await expect
			.poll(() => container.querySelector('[data-testid="mermaid-diagram"] svg'), {
				timeout: 20_000,
			})
			.not.toBeNull();
		await expect.element(page.getByText("const a = 1;")).toBeInTheDocument();
	}, 40_000);
	it("keeps a mermaid fence as code where diagrams are not asked for (the chat)", async () => {
		const { container } = await render(MarkdownRenderer, { content });
		await expect.element(page.getByText("Intro")).toBeInTheDocument();
		await new Promise((r) => setTimeout(r, 500));
		expect(container.querySelector('[data-testid="mermaid-diagram"]')).toBeNull();
	});
});
