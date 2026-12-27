/**
 * How Settings, Resources and Administration are walked through (ADR 0175), in the real app: on a
 * phone a list and one topic per screen, the arrow and the phone's Back going up one level at a
 * time, "Back to chat" on every one of them, and typed text never dropped without asking.
 */
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";

const PHONE = { width: 390, height: 844 };

test.describe("on a phone", () => {
	test.use({ viewport: PHONE });

	test("@smoke up and Back go one level at a time, and Back to chat leaves from any depth", async ({
		page,
		mockOpenAI,
	}) => {
		await mockOpenAI.setDefaultScenario({ content: ["Hello."], chunkDelayMs: 5 });
		await page.goto(`${E2E_APP_BASE}/`);
		await page.getByPlaceholder("Ask anything").fill("hi");
		await page.getByRole("button", { name: "Send message" }).click();
		await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
		const chat = page.url();

		await page.goto(`${E2E_APP_BASE}/resources`);
		const list = page.getByRole("heading", { name: "Resources", level: 1 });
		await expect(list).toBeVisible();
		await page.getByRole("link", { name: "Skills", exact: true }).click();
		const topic = page.getByRole("heading", { name: "Skills", level: 1 });
		await expect(topic).toBeVisible();
		await expect(list).toBeHidden();

		// An item opened in the topic is a level of its own.
		await page.getByRole("button", { name: "New skill" }).first().click();
		const item = page.getByRole("heading", { name: "New skill", level: 1 });
		await expect(item).toBeVisible();
		await page.goBack();
		await expect(topic).toBeVisible();
		await page.goBack();
		await expect(list).toBeVisible();

		// The arrow does the same.
		await page.getByRole("link", { name: "Skills", exact: true }).click();
		await page.getByRole("button", { name: "New skill" }).first().click();
		await expect(item).toBeVisible();
		await page.getByTestId("settings-up").click();
		await expect(topic).toBeVisible();
		await page.getByTestId("settings-up").click();
		await expect(list).toBeVisible();

		await page.getByRole("link", { name: "Skills", exact: true }).click();
		await page.getByRole("button", { name: "New skill" }).first().click();
		await expect(item).toBeVisible();
		await page.getByRole("link", { name: "Back to chat" }).click();
		await expect(page).toHaveURL(chat);
	});

	test("typed text asks before it is lost, and a choice needs no Save", async ({ page }) => {
		await page.goto(`${E2E_APP_BASE}/settings`);
		await page.getByRole("link", { name: /^Language and location/ }).click();
		await page.getByLabel("Share my location").selectOption("place");
		await expect(page.getByTestId("settings-saved")).toBeVisible();
		await expect(page.getByTestId("save-bar")).toHaveCount(0);

		await page.getByLabel("Place", { exact: true }).fill("Turin");
		await expect(page.getByTestId("save-bar")).toBeInViewport();
		await page.goBack();
		await expect(page.getByRole("heading", { name: "Leave without saving?" })).toBeVisible();
		await page.getByRole("button", { name: "Keep editing" }).click();
		await expect(page.getByLabel("Place", { exact: true })).toHaveValue("Turin");

		await page.goBack();
		await page.getByRole("button", { name: "Discard changes" }).click();
		await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();

		await page.getByRole("link", { name: /^Language and location/ }).click();
		await expect(page.getByLabel("Place", { exact: true })).toHaveValue("");
		await page.getByLabel("Place", { exact: true }).fill("Turin");
		await page.getByTestId("save-bar-save").click();
		await expect(page.getByTestId("save-bar")).toHaveCount(0);
		await expect(page.getByTestId("settings-saved")).toBeVisible();
		await page.reload();
		await expect(page.getByLabel("Place", { exact: true })).toHaveValue("Turin");
	});
});

test("on a wide screen the list stays beside the topic, and old addresses find their screen", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`${E2E_APP_BASE}/settings`);
	await expect(page).toHaveURL(/\/settings\/appearance$/);
	const list = page.getByRole("navigation", { name: "Settings sections" });
	await expect(list).toBeVisible();
	await list.getByRole("link", { name: "Chats", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Chats", level: 1 })).toBeVisible();
	await expect(list).toBeVisible();
	await expect(page.getByRole("link", { name: "Back to chat" })).toBeVisible();

	await page.goto(`${E2E_APP_BASE}/settings/application#tool-approvals`);
	await expect(page).toHaveURL(/\/settings\/chats#tool-approvals$/);
	await page.goto(`${E2E_APP_BASE}/settings/application`);
	await expect(page).toHaveURL(/\/settings\/appearance$/);
});
