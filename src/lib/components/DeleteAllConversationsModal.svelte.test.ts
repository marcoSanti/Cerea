/** "Delete all chats" in the settings, and the chats' agent sessions. */
import { afterEach, describe, expect, it, vi } from "vitest";
import DeleteAllConversationsModal from "./DeleteAllConversationsModal.svelte";
import { renderWithApp, unmountRendered } from "./__tests__/renderWithApp.ts";
import { startedItem, stubStartedApi } from "./__tests__/startedApi.ts";

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const confirm = () =>
	[...document.body.querySelectorAll("button")].find((b) => b.className.includes("bg-red-600")) as
		HTMLButtonElement | undefined;

async function open(isOpen = true) {
	const ondelete = vi.fn();
	await renderWithApp(
		DeleteAllConversationsModal,
		{ open: isOpen, ondelete },
		{ page: { data: { codeAgentsEnabled: true } } }
	);
	return { sent: () => ondelete.mock.calls.map(([sessions]) => sessions.agents) };
}

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("DeleteAllConversationsModal", () => {
	it("asks nothing while it is closed", async () => {
		const api = stubStartedApi([startedItem("one")]);
		await open(false);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(api.asked).toHaveLength(0);
	});

	it("lists what every chat started, deleted with them by default", async () => {
		const api = stubStartedApi([startedItem("one")]);
		const release = api.hold();
		const { sent } = await open();
		await vi.waitFor(() => expect(confirm()?.disabled).toBe(true));
		release();
		await vi.waitFor(() => expect(confirm()?.disabled).toBe(false));
		expect(api.asked[0].get("all")).toBe("true");
		expect(text()).toContain("Your chats started 1 agent session.");
		confirm()?.click();
		expect(sent()).toEqual(["delete"]);
	});
});
