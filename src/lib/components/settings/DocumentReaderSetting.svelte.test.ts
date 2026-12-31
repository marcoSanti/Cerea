/** A user's default reader: saved on change, and put back when the save fails. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { saveNote } from "#lib/settings/saveNote.svelte.ts";
import DocumentReaderSetting from "./DocumentReaderSetting.svelte";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";

afterEach(() => vi.unstubAllGlobals());

function stub(
	putStatus: number,
	own = ["my/scan", "my/docling"],
	stored: string | null = "my/scan"
) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url: string, init?: { method?: string }) => {
			if (init?.method === "PUT") {
				return putStatus === 200
					? Response.json({ reader_model: "my/docling" })
					: Response.json(
							{ message: "“my/docling” is not a document reader you can use." },
							{ status: putStatus }
						);
			}
			return Response.json({
				reader_model: stored,
				reader_models: own,
				reader_default: "my/scan",
			});
		})
	);
}

describe("DocumentReaderSetting", () => {
	it("lets a user clear a stored reader that is no longer theirs", async () => {
		stub(200, [], "my/gone");
		await renderWithApp(DocumentReaderSetting, {});
		const select = page.getByRole("combobox");
		await expect.element(select).toHaveDisplayValue("my/gone");
		await select.selectOptions("");
		await expect.poll(() => saveNote.visible).toBe(true);
		const put = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "PUT");
		expect(JSON.parse(String(put?.[1]?.body))).toEqual({ reader_model: null });
		await expect
			.poll(() => document.querySelector('[data-testid="document-reader-setting"]'))
			.toBeNull();
	});

	it("has no row for a user with no reader of their own", async () => {
		stub(200, [], null);
		let settled = false;
		await renderWithApp(DocumentReaderSetting, { onsettled: () => (settled = true) });
		await expect.poll(() => settled).toBe(true);
		expect(document.querySelector('[data-testid="document-reader-setting"]')).toBeNull();
	});

	it("keeps the new choice when the save works", async () => {
		stub(200);
		await renderWithApp(DocumentReaderSetting, {});
		const select = page.getByRole("combobox");
		await expect.element(select).toHaveDisplayValue("my/scan");
		await select.selectOptions("my/docling");
		await expect.element(select).toHaveDisplayValue("my/docling");
		await expect.poll(() => saveNote.visible).toBe(true);
	});

	it("puts the select back and says why when the save is refused", async () => {
		stub(400);
		await renderWithApp(DocumentReaderSetting, {});
		const select = page.getByRole("combobox");
		await expect.element(select).toHaveDisplayValue("my/scan");
		await select.selectOptions("my/docling");
		await expect
			.element(page.getByRole("alert"))
			.toMatchTextContent("not a document reader you can use");
		await expect.element(select).toHaveDisplayValue("my/scan");
	});
});
