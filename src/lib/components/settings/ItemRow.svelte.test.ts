import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import ItemRow from "./ItemRow.svelte";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";

describe("ItemRow", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	const text = () => document.querySelector("li")?.textContent?.replace(/\s+/g, " ").trim();

	it("shows the name, the line, the facts and the state, and opens from anywhere on it", async () => {
		const onclick = vi.fn();
		await renderWithApp(ItemRow, {
			title: "Quantum papers",
			detail: "3 documents",
			facts: ["Access key", false, "42 tools"],
			state: { label: "Off" },
			onclick,
		} as never);
		expect(text()).toBe("Quantum papers 3 documents Access key · 42 tools Off");
		await page.getByRole("listitem").click({ position: { x: 5, y: 5 } });
		expect(onclick).toHaveBeenCalledOnce();
	});

	it("puts a problem first, and is a link when it has an address", async () => {
		await renderWithApp(ItemRow, {
			title: "GitLab",
			facts: ["31 tools"],
			problem: { label: "No key yet", tone: "warn" },
			href: "/chat/x",
		} as never);
		await expect
			.element(page.getByRole("link", { name: "GitLab" }))
			.toHaveAttribute("href", "/chat/x");
		expect(text()).toBe("GitLab No key yet · 31 tools");
	});
});
