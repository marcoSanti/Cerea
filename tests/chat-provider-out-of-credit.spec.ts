/**
 * The provider behind a chat's single model is out of credit. Retry alone can
 * only fail again, so the failed turn offers another model: the composer's own
 * picker, and a pick switches the chat and runs that turn on it. The composer
 * keeps its model pill in the failed state.
 */
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";

const BROKE = "test-org/artifact-tool";
const OTHER = "test-org/artifact-tags";

test("out of credit upstream: the card offers another model, and the pick retries the turn on it", async ({
	page,
	db,
	session,
	mockOpenAI,
}) => {
	test.setTimeout(90_000);
	await db
		.collection("settings")
		.updateOne({ sessionId: session.sessionId }, { $set: { activeModel: BROKE } });
	await mockOpenAI.setDefaultScenario({
		errorStatus: 401,
		errorMessage: "Insufficient Balance.",
		routes: [
			{
				contains: `"model":"${OTHER}"`,
				scenario: { content: ["It", " works", " now."], chunkDelayMs: 5 },
			},
		],
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await page.getByPlaceholder("Ask anything").fill("hello");
	await page.getByRole("button", { name: "Send message" }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);

	const card = page.getByTestId("provider-refused");
	await expect(card).toBeVisible({ timeout: 30_000 });
	await expect(card).toContainText("has run out of credit");
	await expect(page.getByTestId("turn-failed-retry")).toBeVisible();
	// The composer keeps its model pill while the turn is in error.
	await expect(
		page
			.getByRole("form", { name: "file dropzone" })
			.getByRole("button", { name: "Model and effort" })
	).toBeVisible();

	await page.getByTestId("provider-refused-choose").getByRole("button").click();
	await page
		.getByRole("menuitem")
		.filter({ hasText: /artifact-tags|Artifact Tags/i })
		.first()
		.click();

	await expect(page.getByText("It works now.")).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId("provider-refused")).toHaveCount(0);
	const requests = (await mockOpenAI.requests()).filter(
		(r) => r.path === "/v1/chat/completions" && r.stream
	);
	expect(requests.at(-1)?.body.model).toBe(OTHER);
});
