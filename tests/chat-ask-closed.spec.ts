/**
 * A question whose reply has ended must not stay over the composer: after a Stop, after a reload,
 * and when the page still shows it as open.
 */
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";
import type { Locator, Page } from "playwright/test";

const QUESTION = {
	questions: [
		{
			question: "Which format should the summary use?",
			header: "Format",
			multiSelect: false,
			options: [
				{ label: "Bullet points", description: "Short, scannable" },
				{ label: "One paragraph", description: "Prose" },
			],
		},
	],
};

type MockOpenAI = Parameters<Parameters<typeof test>[2]>[0]["mockOpenAI"];

async function asked(page: Page, mockOpenAI: MockOpenAI): Promise<Locator> {
	await mockOpenAI.setDefaultScenario({
		toolCalls: [{ id: "call_ask", name: "ask_user_question", arguments: JSON.stringify(QUESTION) }],
		content: ["Fine", "."],
		chunkDelayMs: 10,
		finishReason: "stop",
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await page.getByPlaceholder("Ask anything").fill("summarise this for me");
	await page.getByRole("button", { name: "Send message" }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	const card = page.getByRole("group", { name: "Question from the assistant" });
	await expect(card).toBeVisible({ timeout: 30_000 });
	// The turn's late updates are in: the card that stays.
	await page.reload();
	await expect(card).toBeVisible({ timeout: 30_000 });
	return card;
}

/** Stops the reply that asked from elsewhere, as another tab or device does. */
async function stopElsewhere(page: Page) {
	const status = await page.evaluate(async (base: string) => {
		const id = location.pathname.split("/").at(-1);
		const messages = await (await fetch(`${base}/api/v3/conversations/${id}/messages`)).json();
		const reply = messages.items.find((item: { role: string }) => item.role === "assistant");
		const stopped = await fetch(`${base}/api/v3/conversations/${id}/messages/${reply.id}/stop`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		return stopped.status;
	}, E2E_APP_BASE);
	expect(status).toBe(200);
}

test("a question closed with its reply leaves the page and stays gone, and the chat goes on", async ({
	page,
	mockOpenAI,
}) => {
	const card = await asked(page, mockOpenAI);
	await stopElsewhere(page);
	await expect(card).toHaveCount(0, { timeout: 30_000 });
	await page.reload();
	await expect(page.getByText("Cancelled with the reply").first()).toBeVisible({ timeout: 30_000 });
	await expect(card).toHaveCount(0);

	await mockOpenAI.setDefaultScenario({
		content: ["Bullets", " it is", "."],
		finishReason: "stop",
	});
	await page.getByTestId("chat-input").fill("Bullet points");
	await page.getByRole("button", { name: "Send message" }).click();
	await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
		"Bullets it is.",
		{ timeout: 30_000 }
	);
});

for (const button of ["Send", "Skip"]) {
	test(`${button} on a question that has already closed takes the card away`, async ({
		page,
		mockOpenAI,
	}) => {
		const card = await asked(page, mockOpenAI);
		// The page has not heard of the end yet: the server refuses the answer.
		await page.route(/\/approvals\/[^/]+$/, async (route) => {
			if (route.request().method() !== "POST") return route.continue();
			await route.fulfill({
				status: 409,
				contentType: "application/problem+json",
				body: JSON.stringify({
					status: 409,
					code: "no_longer_waiting",
					title: "No longer waiting",
					detail: "This request is no longer waiting for an answer.",
				}),
			});
		});
		await page.getByTestId("chat-input").fill("One more thing.");
		await card.getByRole("button", { name: /Bullet points/ }).click();
		await card.getByRole("button", { name: button }).click();

		await expect(card).toHaveCount(0);
		await expect(page.getByText("No longer asked").first()).toBeVisible();
		await expect(page.getByTestId("chat-input")).toHaveValue(
			button === "Send"
				? "One more thing.\n\nWhich format should the summary use?\nBullet points"
				: "One more thing."
		);
	});
}
