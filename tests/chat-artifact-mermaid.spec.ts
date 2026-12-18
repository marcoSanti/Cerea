/**
 * Mermaid diagrams inside a Markdown document: the read view draws a flowchart and a sequence diagram
 * (light and dark), a diagram that does not parse shows its source with a reason, the editor shows the
 * drawing under the source and draws it again after an edit, and nothing is fetched from outside the
 * app. Screenshots go to SHOTS_DIR when set.
 */
import { mkdirSync } from "node:fs";
import { test, expect, E2E_APP_BASE, E2E_APP_ORIGIN } from "./fixtures.ts";
import type { Db } from "mongodb";
import type { Page } from "playwright/test";

const TOOL_MODEL = "test-org/artifact-tool";
const PANEL = /^(File panel|Pannello del file)$/;
const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const DOC = [
	"# Release flow",
	"",
	"How a change reaches users.",
	"",
	"```mermaid",
	"graph TD",
	"  A[Merge] --> B{CI green?}",
	"  B -- yes --> C[Tag release]",
	"  B -- no --> D[Fix it]",
	"  D --> B",
	"```",
	"",
	"Who talks to whom during the export:",
	"",
	"```mermaid",
	"sequenceDiagram",
	"  participant U as User",
	"  participant S as Server",
	"  U->>S: Export the document",
	"  S-->>U: A file with the diagrams drawn",
	"```",
	"",
	"A broken one keeps its source:",
	"",
	"```mermaid",
	"graph TD",
	"  A -->> ((",
	"```",
	"",
].join("\n");

async function useModel(db: Db, session: { sessionId: string }) {
	await db
		.collection("settings")
		.updateOne({ sessionId: session.sessionId }, { $set: { activeModel: TOOL_MODEL } });
}
async function shot(page: Page, name: string) {
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function makeDoc(
	page: Page,
	mockOpenAI: { setDefaultScenario: (s: object) => Promise<void> }
) {
	await mockOpenAI.setDefaultScenario({
		toolCalls: [
			{
				id: "c1",
				name: "artifact",
				arguments: JSON.stringify({
					command: "create",
					identifier: "release-flow",
					type: "markdown",
					title: "Release flow",
					content: DOC,
				}),
			},
		],
		content: ["Here", " it is", "."],
		chunkDelayMs: 10,
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await page.locator("textarea").first().fill("draw the release flow");
	await page.getByRole("button", { name: /Send message|Invia messaggio/ }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	const panel = page.getByLabel(PANEL);
	await expect(panel).toBeVisible({ timeout: 30_000 });
	await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
		"Here it is.",
		{
			timeout: 30_000,
		}
	);
	return panel;
}

for (const scheme of ["light", "dark"] as const) {
	test.describe(scheme, () => {
		test.use({ colorScheme: scheme });

		test(`${scheme}: the document draws its diagrams, the editor shows and redraws them`, async ({
			page,
			mockOpenAI,
			db,
			session,
		}) => {
			await useModel(db, session);
			await page.setViewportSize({ width: 1440, height: 1000 });
			const outside: string[] = [];
			page.on("request", (r) => {
				const url = r.url();
				if (!url.startsWith(E2E_APP_ORIGIN) && !/^(data|blob):/.test(url)) outside.push(url);
			});
			const panel = await makeDoc(page, mockOpenAI);

			// Read view: two drawings and one broken diagram that keeps its source and says why.
			const drawn = panel.locator('[data-testid="mermaid-diagram"][data-state="ready"] svg');
			await expect(drawn).toHaveCount(2, { timeout: 30_000 });
			await expect(panel.getByText("Tag release")).toBeVisible();
			await expect(panel.getByText("Export the document")).toBeVisible();
			const broken = panel.locator('[data-testid="mermaid-diagram"][data-state="error"]');
			await expect(broken).toHaveCount(1);
			await expect(broken).toContainText("could not be drawn");
			await expect(broken).toContainText("A -->> ((");
			await expect(panel.locator('[data-testid="mermaid-diagram"] foreignObject')).toHaveCount(0);
			await shot(page, `read-${scheme}`);

			// Editor: the drawing under the source, drawn again after an edit.
			await panel.getByTestId("artifact-edit-button").click();
			await expect(panel.getByTestId("artifact-editor")).toHaveAttribute("data-state", "ready", {
				timeout: 20_000,
			});
			const previews = panel.locator(".milkdown .preview svg");
			await expect(previews).toHaveCount(2, { timeout: 30_000 });
			await expect(panel.locator(".milkdown .preview .diagram-error")).toHaveCount(1);
			await shot(page, `editor-${scheme}`);
			await panel.locator(".cm-content").first().click();
			await page.keyboard.press("Control+End");
			await page.keyboard.type("\n  C --> E[Celebrate]");
			await expect(panel.locator(".milkdown .preview").first()).toContainText("Celebrate", {
				timeout: 20_000,
			});
			await shot(page, `editor-edited-${scheme}`);

			expect(outside).toEqual([]);
		});
	});
}
