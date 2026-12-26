/** The delete dialog of one chat, with the agent sessions it started. */
import { afterEach, describe, expect, it, vi } from "vitest";
import DeleteConversationModal from "./DeleteConversationModal.svelte";
import { renderWithApp, unmountRendered } from "./__tests__/renderWithApp.ts";
import { startedItem, stubStartedApi, type StartedApi } from "./__tests__/startedApi.ts";

const conversationId = "a".repeat(24);
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (label: string) =>
	[...document.body.querySelectorAll("button")].find(
		(b) => b.textContent?.trim() === label
	) as HTMLButtonElement;
const boxes = () => document.body.querySelectorAll<HTMLInputElement>("input[type=checkbox]");

async function open(agents = true) {
	const ondelete = vi.fn();
	await renderWithApp(
		DeleteConversationModal,
		{ open: true, title: "Trip", conversationId, ondelete },
		{ page: { data: { codeAgentsEnabled: agents } } }
	);
	return { ondelete, sent: () => ondelete.mock.calls.map(([sessions]) => sessions.agents) };
}
const settled = () => vi.waitFor(() => expect(button("Delete").disabled).toBe(false));

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("DeleteConversationModal", () => {
	let api: StartedApi;

	it("asks nothing without coding agents", async () => {
		api = stubStartedApi([startedItem("x")]);
		const { sent } = await open(false);
		button("Delete").click();
		expect(sent()).toEqual([undefined]);
		expect(api.asked).toHaveLength(0);
	});

	it("is as before for a chat that started none, with Delete focused", async () => {
		stubStartedApi();
		const { sent } = await open();
		await settled();
		expect(boxes()).toHaveLength(0);
		await vi.waitFor(() => expect(document.activeElement).toBe(button("Delete")));
		button("Delete").click();
		expect(sent()).toEqual([undefined]);
	});

	it("waits for the check, lists the sessions and has one box, unticked", async () => {
		api = stubStartedApi([
			startedItem("one", { state: "running" }),
			startedItem("two", { computerOffline: true, usedByAnotherConversation: true }),
		]);
		const release = api.hold();
		const { sent } = await open();
		expect(button("Delete").disabled).toBe(true);
		await vi.waitFor(() => expect(text()).toContain("Checking for agent sessions"));
		release();
		await settled();
		expect([...boxes()].map((box) => box.checked)).toEqual([false]);
		expect(text()).toContain("This chat started 2 agent sessions. They are deleted with the chat.");
		expect(text()).toContain("Laptop › repo · Working");
		expect(text()).toContain("Computer is offline: deleted when it is back");
		expect(text()).toContain("Another chat also uses it");
		expect(text()).toContain("Keep these sessions");
		button("Delete").click();
		expect(sent()).toEqual(["delete"]);
		// The server deletes: the dialog sends no delete of its own.
		expect(api.sent).toEqual([]);
	});

	it("sends keep once ticked", async () => {
		stubStartedApi([startedItem("one")]);
		const { sent } = await open();
		await settled();
		expect(text()).toContain("Keep this session");
		boxes()[0].click();
		button("Delete").click();
		expect(sent()).toEqual(["keep"]);
	});

	it("says when it could not check, with the same box ticked", async () => {
		stubStartedApi().broken = true;
		const { sent } = await open();
		await settled();
		expect(text()).toContain("Any it started are kept unless you untick the box.");
		expect([...boxes()].map((box) => (box as HTMLInputElement).checked)).toEqual([true]);
		button("Delete").click();
		expect(sent()).toEqual(["keep"]);
	});
});
