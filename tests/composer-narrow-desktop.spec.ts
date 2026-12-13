/**
 * The composer keeps its bottom margin in a narrow window that is not a phone:
 * the desktop app with its tool panel open leaves the chat about 540 px wide,
 * so the phone layout applies, but there is a mouse and no home indicator (no
 * safe-area padding). Its whole box (border and rounded corners) must sit
 * clear of the bottom edge: 16 px there, as in the wide layout. A real phone
 * keeps its 8 px (the safe-area padding adds the rest).
 */
import { test, expect, E2E_APP_BASE } from "./fixtures";
import type { Page } from "playwright/test";

async function composerBox(page: Page) {
	await page.goto(`${E2E_APP_BASE}/`);
	const form = page.locator(".composer-fade form").last();
	await expect(form).toBeVisible();
	const box = await form.boundingBox();
	if (!box) throw new Error("no composer box");
	return box;
}

test.describe("without touch", () => {
	for (const size of [
		{ width: 540, height: 590 },
		{ width: 800, height: 590 },
		{ width: 1200, height: 800 },
	]) {
		test(`composer ends at least 16px above the bottom edge at ${size.width}×${size.height}`, async ({
			page,
		}) => {
			await page.setViewportSize(size);
			const box = await composerBox(page);
			// An empty chat lifts the composer at md and up; a narrow one keeps it at the floor.
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.y + box.height).toBeLessThanOrEqual(size.height - 16);
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(size.width);
		});
	}
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

	test("the composer keeps its 8px margin", async ({ page }) => {
		const box = await composerBox(page);
		expect(box.y + box.height).toBeLessThanOrEqual(664 - 8);
		expect(box.y + box.height).toBeGreaterThan(664 - 16);
	});
});
