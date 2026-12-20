import ChatInput from "./ChatInput.svelte";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { writable } from "svelte/store";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));

const settingsContext = new Map<string, unknown>([["settings", writable({ activeModel: "m" })]]);

async function pressEnter(files: File[]) {
	const onsubmit = vi.fn();
	const screen = await renderWithApp(
		ChatInput,
		{ placeholder: "Ask anything", value: "", files, onsubmit },
		{
			page: { params: {}, data: { user: { username: "tester" }, loginEnabled: true } },
			context: settingsContext,
		}
	);
	const box = screen.container.querySelector("textarea") as HTMLTextAreaElement;
	box.focus();
	box.dispatchEvent(
		new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
	);
	return { onsubmit, screen };
}

describe("Enter with attachments only", () => {
	it("submits when a file is attached and the text is empty", async () => {
		const { onsubmit, screen } = await pressEnter([
			new File(["x"], "a.txt", { type: "text/plain" }),
		]);
		await tick();
		expect(onsubmit).toHaveBeenCalledTimes(1);
		screen.unmount();
	});

	it("does not submit when there is neither text nor a file", async () => {
		const { onsubmit, screen } = await pressEnter([]);
		await tick();
		expect(onsubmit).not.toHaveBeenCalled();
		screen.unmount();
	});
});
