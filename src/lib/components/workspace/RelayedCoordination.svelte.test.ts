import { afterEach, describe, expect, it } from "vitest";
import { get, writable } from "svelte/store";
import { renderWithApp, unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import RelayedCoordination from "./RelayedCoordination.svelte";

afterEach(async () => {
	await unmountRendered();
	document.body.innerHTML = "";
});

async function mount(initial: Record<string, unknown>, data: Record<string, unknown> = {}) {
	const store = writable<{ activeModel: string; relayedCoordinationEnabled?: boolean }>({
		activeModel: "m",
		...initial,
	});
	const view = await renderWithApp(
		RelayedCoordination,
		{},
		{
			context: new Map<unknown, unknown>([["settings", store]]),
			page: { data },
		}
	);
	return { view, store };
}

describe("the relayed-coordination switch (Resources, Agents)", () => {
	it("is on when nothing was ever saved, and says what it does and that the permissions decide", async () => {
		const { view } = await mount({});
		const toggle = view.getByRole("checkbox");
		await expect.element(toggle).toBeChecked();
		await expect
			.element(view.getByText("Let my agents talk to my other computers").first())
			.toBeVisible();
		// The details are in a closed "How it works" section.
		await view.getByText("How it works").click();
		await expect.element(view.getByText(/read, message and start sessions/)).toBeVisible();
		await expect.element(view.getByText(/A session on Ask asks you, on Auto/)).toBeVisible();
	});

	it("saves false when switched off, and true when switched on again", async () => {
		const { view, store } = await mount({});
		await view.getByRole("switch").click();
		expect(get(store).relayedCoordinationEnabled).toBe(false);
		await expect.element(view.getByRole("checkbox")).not.toBeChecked();
		await view.getByRole("switch").click();
		expect(get(store).relayedCoordinationEnabled).toBe(true);
	});

	it("reads an explicit false as off", async () => {
		const { view } = await mount({ relayedCoordinationEnabled: false });
		await expect.element(view.getByRole("checkbox")).not.toBeChecked();
	});

	it("says so, and cannot be changed, when the administrator switched the feature off", async () => {
		const { view, store } = await mount({}, { codeRelayedCoordinationEnabled: false });
		await expect.element(view.getByTestId("relay-off-here")).toBeVisible();
		view
			.getByRole("switch")
			.element()
			.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(get(store).relayedCoordinationEnabled).toBeUndefined();
	});
});
