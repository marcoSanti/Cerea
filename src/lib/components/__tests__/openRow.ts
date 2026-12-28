import { expect, vi } from "vitest";
import { tick } from "svelte";

/** Opens an item's own screen from its row (`ItemRow`), once the row is there. */
export async function openRow(name: string): Promise<void> {
	const row = await vi.waitFor(() => {
		const found = [...document.querySelectorAll<HTMLElement>('[data-testid="row-name"]')].find(
			(element) => element.textContent?.trim() === name
		);
		expect(found, `a row named “${name}”`).toBeDefined();
		return found as HTMLElement;
	});
	row.click();
	await tick();
}
