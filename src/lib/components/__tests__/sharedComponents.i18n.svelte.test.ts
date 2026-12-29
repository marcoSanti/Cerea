/**
 * The shared dialogs and buttons in the `en-XA` pseudo-locale: every word on
 * them comes from the catalogue, so none can be left behind by a translation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-svelte";

import DeleteConversationModal from "../DeleteConversationModal.svelte";
import EditConversationModal from "../EditConversationModal.svelte";
import ExternalLinkModal from "../ExternalLinkModal.svelte";
import FileDrop from "../FileDrop.svelte";
import ModelPickerDialog from "../ModelPickerDialog.svelte";
import MoveMenu from "../MoveMenu.svelte";
import NavFooter from "../nav/NavFooter.svelte";
import RetryBtn from "../RetryBtn.svelte";
import StopGeneratingBtn from "../StopGeneratingBtn.svelte";
import UpdateBanner from "../UpdateBanner.svelte";
import { renderWithApp } from "./renderWithApp";
import { unbracketedWords, useEnglish, usePseudoLocale } from "./enXaManage";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));

beforeEach(usePseudoLocale);
afterEach(useEnglish);

// What a person typed or the API sent: not words of ours.
const DATA = [/^(Holiday plans|Model A|alice|notes\.txt)$/, /^https:\/\/example\.com/];
const hasStray = () => expect(unbracketedWords(DATA)).toEqual([]);

describe("shared components, in the pseudo-locale", () => {
	it("the chat dialogs", async () => {
		const screens = [
			await render(DeleteConversationModal, {
				open: true,
				title: "Holiday plans",
				conversationId: "a".repeat(24),
			}),
			await render(EditConversationModal, { open: true, title: "Holiday plans" }),
			await render(ExternalLinkModal, { url: new URL("https://example.com/x") }),
		];
		await expect.element(screens[0].getByText("Holiday plans")).toBeVisible();
		hasStray();
	});

	it("the buttons", async () => {
		await render(RetryBtn, {});
		await render(StopGeneratingBtn, {});
		await render(UpdateBanner, { show: true });
		await render(MoveMenu, {
			label: "Holiday plans",
			onmove: () => {},
			onremove: () => {},
			ondelete: () => {},
		});
		await render(FileDrop, { files: [new File(["x"], "notes.txt")], maxBytes: 5 * 1024 * 1024 });
		hasStray();
	});

	it("the model picker", async () => {
		await render(ModelPickerDialog, {
			models: [
				{ id: "a", name: "Model A", baseName: "Base", description: "Mine" },
				{ id: "b", name: "Model B" },
			] as never,
			currentId: "a",
			title: "Switch",
			subtitle: "Pick one",
			busy: null,
			onchoose: () => {},
			onclose: () => {},
		} as never);
		expect(unbracketedWords([...DATA, /^(Switch|Pick one|Model B|Base|Mine|· Base)$/])).toEqual([]);
	});

	it("the sidebar footer", async () => {
		const footer = await renderWithApp(NavFooter, { user: { username: "alice" } } as never);
		// The menu's items are the footer's words: open it.
		await footer.getByTestId("user-menu-button").click();
		hasStray();
	});
});
