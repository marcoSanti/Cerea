import CompactionSection from "./CompactionSection.svelte";
import { renderScreen, saveBar } from "#lib/components/__tests__/settingsScreen.ts";
import { unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const calls: { url: string; init?: RequestInit }[] = [];

function stub(configurable = true) {
	calls.length = 0;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			return Response.json({ percent: 80, min: 30, max: 90, configurable });
		})
	);
}

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("Administration -> Assistant -> Long chats", () => {
	it("shows the percentage and saves a new one", async () => {
		stub();
		await renderScreen(CompactionSection);
		const input = page.getByTestId("compaction-percent");
		await expect.element(input).toHaveValue(80);
		expect(saveBar.isShown()).toBe(false);
		await input.fill("95");
		await expect.element(saveBar.save()).toBeDisabled();
		await input.fill("60");
		await saveBar.save().click();
		await vi.waitFor(() => expect(calls.at(-1)?.init?.method).toBe("PATCH"));
		expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual({ percent: 60 });
	});

	it("cannot be changed when configuration is environment-only", async () => {
		stub(false);
		await renderScreen(CompactionSection);
		await expect.element(page.getByTestId("compaction-percent")).toBeDisabled();
	});
});
