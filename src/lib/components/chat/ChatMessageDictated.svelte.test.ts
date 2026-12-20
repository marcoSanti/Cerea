import { describe, it, expect } from "vitest";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import ChatMessage from "./ChatMessage.svelte";

const mount = (message: Record<string, unknown>) =>
	renderWithApp(
		ChatMessage,
		{ message: { id: "m1", children: [], from: "user", content: "hi", ...message } } as never,
		{}
	);

describe("a message with some spoken text", () => {
	it("carries a microphone mark that says Dictated", async () => {
		const view = await mount({ dictated: true });
		const mark = view.getByTestId("dictated-mark");
		await expect.element(mark).toBeVisible();
		await expect.element(mark).toHaveAttribute("aria-label", "Dictated");
		await expect.element(mark).toHaveAttribute("title", "Dictated");
	});

	it("has none when it was only typed", async () => {
		const view = await mount({});
		expect(view.baseElement.querySelector("[data-testid='dictated-mark']")).toBeNull();
	});
});
