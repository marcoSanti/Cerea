/**
 * The phone's section switcher (Tools has it): below `md` it replaces the tab row
 * with one button naming the current section, and a bottom sheet lists the
 * rest. Each section is a link to its own address.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-svelte";

import SectionSwitcher from "./SectionSwitcher.svelte";
import LucideBoxes from "~icons/lucide/boxes";
import LucideBrain from "~icons/lucide/brain";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const SECTIONS = [
	{ href: "/x?tab=a", label: "Alpha", icon: LucideBoxes },
	{ href: "/x?tab=b", label: "Beta", icon: LucideBrain },
];

/** Links must not leave the test page: record the address instead. */
let followed: string[] = [];
const swallow = (event: MouseEvent) => {
	const link = (event.target as Element).closest("a");
	if (!link) return;
	event.preventDefault();
	followed.push(link.getAttribute("href") ?? "");
};
beforeEach(async () => {
	followed = [];
	document.addEventListener("click", swallow, true);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ data: [], items: [], nextCursor: null }))
	);
	await page.viewport(390, 800);
});
afterEach(() => {
	document.removeEventListener("click", swallow, true);
	vi.unstubAllGlobals();
});

const trigger = () => page.getByTestId("section-switcher");
const sheetLabels = () =>
	[...document.querySelectorAll('[role="dialog"] a')].map((a) => a.textContent?.trim());

describe("SectionSwitcher", () => {
	it("shows the current section on a phone and lists every section in the sheet", async () => {
		await render(SectionSwitcher, {
			label: "Things",
			sections: SECTIONS,
			current: "/x?tab=b",
		} as never);
		await expect.element(trigger()).toBeVisible();
		await expect.element(trigger()).toMatchTextContent("Beta");
		await expect.element(trigger()).toHaveAttribute("aria-haspopup", "dialog");
		await expect.element(trigger()).toHaveAttribute("aria-expanded", "false");

		await trigger().click();
		await expect.element(trigger()).toHaveAttribute("aria-expanded", "true");
		expect(sheetLabels()).toEqual(["Alpha", "Beta"]);
		const current = document.querySelector('[role="dialog"] a[aria-current="page"]');
		expect(current?.textContent).toContain("Beta");
		// Focus starts on the current section.
		expect(document.activeElement).toBe(current);
	});

	it("navigates by the section's own address and closes", async () => {
		await render(SectionSwitcher, {
			label: "Things",
			sections: SECTIONS,
			current: "/x?tab=b",
		} as never);
		await trigger().click();
		await page.getByRole("link", { name: "Alpha" }).click();
		expect(followed).toEqual(["/x?tab=a"]);
		await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
	});

	it("closes on Escape and gives focus back to the button", async () => {
		await render(SectionSwitcher, {
			label: "Things",
			sections: SECTIONS,
			current: "/x?tab=a",
		} as never);
		await trigger().click();
		expect(document.querySelector('[role="dialog"]')).not.toBeNull();
		await userEvent.keyboard("{Escape}");
		await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
		await expect.element(trigger()).toHaveFocus();
	});

	it("is not there from md up, where the tab row is", async () => {
		await page.viewport(1000, 800);
		await render(SectionSwitcher, {
			label: "Things",
			sections: SECTIONS,
			current: "/x?tab=a",
		} as never);
		await expect.element(trigger()).not.toBeVisible();
	});
});
