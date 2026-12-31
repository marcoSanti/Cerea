/**
 * The Resources page's list (it was the Workspace page), through the real app: each screen is an address
 * (`/resources?tab=<key>`), the current one is marked, Custom models is a section of Models, and
 * connectors are two screens, remote and local (on in this stack through
 * LOCAL_CONNECTORS_ENABLED), old addresses included.
 * What a screen's manager does is the per-area specs' business; this is the
 * frame around them.
 */
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";

test("@smoke the Resources list navigates between managers, with remote and local connectors apart", async ({
	page,
}) => {
	await page.goto(`${E2E_APP_BASE}/resources`);

	// Custom models are a section, not a screen.
	await expect(page.getByRole("link", { name: "Custom models", exact: true })).toHaveCount(0);
	// On a wide screen a bare /resources opens Models, with the user's own models under it.
	await expect(page.getByRole("link", { name: "Models", exact: true })).toHaveAttribute(
		"aria-current",
		"page"
	);
	await expect(page.getByRole("heading", { name: "Your custom models", level: 2 })).toBeVisible();

	await page.getByRole("link", { name: "Remote connectors", exact: true }).click();
	await expect(page).toHaveURL(/\/resources\?tab=mcp$/);
	await expect(page.getByRole("heading", { name: "Remote connectors", level: 1 })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Connect a computer" })).toHaveCount(0);

	await page.getByRole("link", { name: "Local connectors", exact: true }).click();
	await expect(page).toHaveURL(/\/resources\?tab=local$/);
	await expect(page.getByRole("heading", { name: "Local connectors", level: 1 })).toBeVisible();
	await expect(page.getByRole("heading", { name: "Connect a computer" })).toBeVisible();

	// The address alone selects a screen, so a reload lands on the same one.
	await page.reload();
	await expect(page.getByRole("heading", { name: "Connect a computer" })).toBeVisible();
});

test("old addresses of Local connectors and Custom models still open them", async ({ page }) => {
	await page.goto(`${E2E_APP_BASE}/resources?tab=mcp#on-your-machines`);
	await expect(page).toHaveURL(/\/resources\?tab=local$/);
	await expect(page.getByRole("heading", { name: "Local connectors", level: 1 })).toBeVisible();

	await page.goto(`${E2E_APP_BASE}/resources?tab=custom`);
	await expect(page).toHaveURL(/\/resources\?tab=models#custom-models$/);
	await expect(page.getByRole("heading", { name: "Your custom models", level: 2 })).toBeVisible();
});

test("the old /workspace address redirects to /resources, query and sub-path kept", async ({
	page,
}) => {
	await page.goto(`${E2E_APP_BASE}/workspace`);
	// On a wide screen the list opens its first screen beside it.
	await expect(page).toHaveURL(/\/resources\?tab=models$/);
	await expect(page.getByRole("heading", { name: "Models", level: 1 })).toBeVisible();

	await page.goto(`${E2E_APP_BASE}/workspace?tab=mcp`);
	await expect(page).toHaveURL(/\/resources\?tab=mcp$/);

	// An old tab address from the Workspace days lands on its screen in one hop.
	await page.goto(`${E2E_APP_BASE}/workspace?tab=local`);
	await expect(page).toHaveURL(/\/resources\?tab=local$/);

	const res = await page.request.get(`${E2E_APP_BASE}/workspace/anything?tab=kb`, {
		maxRedirects: 0,
	});
	expect(res.status()).toBe(308);
	expect(res.headers()["location"]).toMatch(/\/resources\/anything\?tab=kb$/);
});
