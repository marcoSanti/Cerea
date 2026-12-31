import WebSearchSection from "./WebSearchSection.svelte";
import { renderScreen } from "#lib/components/__tests__/settingsScreen.ts";
import { unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

function stub(state: { state: string; backend: string | null }) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json(state))
	);
}

const render = (consoleEnabled: boolean) =>
	renderScreen(WebSearchSection, {}, { page: { data: { consoleEnabled } } });

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("Administration -> Web -> Web search", () => {
	it("names the backend of the administrator's billing group, and links to the console", async () => {
		stub({ state: "on", backend: "jina" });
		await render(true);
		await expect.element(page.getByText("Your billing group searches with jina")).toBeVisible();
		await expect
			.element(page.getByRole("link", { name: "Web search in the console" }))
			.toHaveAttribute("href", "/console/admin/search");
		// Nothing to choose here.
		expect(document.querySelector("#web-search select")).toBeNull();
	});

	it("says web search is off for the group", async () => {
		stub({ state: "off", backend: null });
		await render(true);
		await expect.element(page.getByText("Web search is off for your billing group")).toBeVisible();
	});

	it.each([
		["none", "No search backend is available to your billing group"],
		["unknown", "The gateway did not answer"],
	])("says so when the state is %s", async (state, label) => {
		stub({ state, backend: null });
		await render(true);
		await expect.element(page.getByText(label)).toBeVisible();
		expect(document.body.textContent).not.toContain("Web search is off");
	});

	it("says it is on where the gateway does not name the backend, and links nowhere without a console", async () => {
		stub({ state: "on", backend: null });
		await render(false);
		await expect.element(page.getByText("Web search is on for your billing group")).toBeVisible();
		expect(document.querySelector('a[href="/console/admin/search"]')).toBeNull();
	});
});
