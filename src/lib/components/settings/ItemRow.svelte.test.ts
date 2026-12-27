import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import ItemRow from "./ItemRow.svelte";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";

describe("ItemRow", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("is one button with the name, the line and the state, which opens the item", async () => {
		const onclick = vi.fn();
		await renderWithApp(ItemRow, {
			title: "Quantum papers",
			detail: "3 documents",
			state: { label: "1 failed", tone: "bad" },
			onclick,
		} as never);
		await page.getByRole("button", { name: "Quantum papers 3 documents 1 failed" }).click();
		expect(onclick).toHaveBeenCalledOnce();
	});
});
