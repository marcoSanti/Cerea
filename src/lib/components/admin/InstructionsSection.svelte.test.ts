/**
 * The admin Assistant instructions page: load, the live count against the cap,
 * the visibility switch, save and revert, and the same at phone width.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import Page from "./InstructionsSection.svelte";
import { renderScreen, saveBar, savedNote } from "#lib/components/__tests__/settingsScreen.ts";
import { unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

type Call = { method: string; body?: { instructions?: string; visible?: boolean } };

function stubApi(initial = { instructions: "Be brief.", visible: true }, configurable = true) {
	const calls: Call[] = [];
	const held = { ...initial };
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(init.body) : undefined;
			calls.push({ method, body });
			if (method === "PUT") {
				Object.assign(held, body);
				return Response.json(body);
			}
			return Response.json({ ...held, max: 4000, configurable });
		})
	);
	return calls;
}

const box = () => page.getByRole("textbox", { name: "Instructions" });

beforeEach(async () => {
	await page.viewport(1440, 900);
});
afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("Assistant instructions (admin)", () => {
	it("shows the saved text, the explanation, a live count, and the switch on by default", async () => {
		stubApi();
		await renderScreen(Page);
		await expect.element(box()).toHaveValue("Be brief.");
		await expect
			.element(
				page.getByText(
					"Added to every chat's instructions, before each user's own. Not used by coding agents."
				)
			)
			.toBeVisible();
		await expect.element(page.getByText("9 of 4000 characters")).toBeVisible();
		await expect.element(page.getByTestId("instructions-visible")).toBeChecked();

		await box().fill("Be brief and kind.");
		await expect.element(page.getByText("18 of 4000 characters")).toBeVisible();
	});

	it("saves the trimmed text on Save and the switch at once, and says so", async () => {
		const calls = stubApi();
		await renderScreen(Page);
		await expect.element(box()).toHaveValue("Be brief.");
		expect(saveBar.isShown()).toBe(false);

		await box().fill("  Answer in Italian.  ");
		await saveBar.save().click();
		await vi.waitFor(() =>
			expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
				instructions: "Answer in Italian.",
			})
		);
		await expect.element(savedNote()).toBeVisible();
		await expect.element(saveBar.bar()).not.toBeInTheDocument();

		await page.getByTestId("instructions-visible").click();
		await vi.waitFor(() =>
			expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({ visible: false })
		);
	});

	it("does not overwrite what another administrator saved meanwhile", async () => {
		const held = { instructions: "Be brief.", visible: true };
		const calls = stubApi(held);
		await renderScreen(Page);
		await expect.element(box()).toHaveValue("Be brief.");
		const mine = vi.mocked(fetch);
		mine.mockImplementationOnce(async () =>
			Response.json({ instructions: "Be formal.", visible: true, max: 4000, configurable: true })
		);
		await box().fill("Be kind.");
		await saveBar.save().click();
		await expect.element(page.getByRole("alert")).toBeVisible();
		expect(calls.some((c) => c.method === "PUT")).toBe(false);
		await expect.element(box()).toHaveValue("Be kind.");
	});

	it("reverts unsaved edits, and refuses to save past the cap", async () => {
		const calls = stubApi();
		await renderScreen(Page);
		await expect.element(box()).toHaveValue("Be brief.");
		await box().fill("x".repeat(4001));
		await expect.element(page.getByText("4001 of 4000 characters")).toBeVisible();
		await expect.element(saveBar.save()).toBeDisabled();

		await saveBar.discard().click();
		await expect.element(box()).toHaveValue("Be brief.");
		expect(calls.some((c) => c.method === "PUT")).toBe(false);
	});

	it("counts the trimmed text, like the server: padding is neither counted nor a reason to refuse", async () => {
		stubApi();
		await renderScreen(Page);
		await expect.element(box()).toHaveValue("Be brief.");
		await box().fill("  Be brief  ");
		await expect.element(page.getByText("8 of 4000 characters")).toBeVisible();

		await box().fill("x".repeat(4000) + "     ");
		await expect.element(page.getByText("4000 of 4000 characters")).toBeVisible();
		await expect.element(saveBar.save()).toBeEnabled();
	});

	it("works at 390px: no sideways scroll, and every control reachable", async () => {
		await page.viewport(390, 800);
		stubApi();
		await renderScreen(Page);
		await expect.element(box()).toHaveValue("Be brief.");
		await box().fill("Be brief and kind.");
		await expect.element(page.getByText("18 of 4000 characters")).toBeVisible();
		await expect.element(page.getByTestId("instructions-visible")).toBeVisible();
		await expect.element(saveBar.discard()).toBeVisible();
		await expect.element(saveBar.save()).toBeVisible();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
			document.documentElement.clientWidth
		);
	});
});
