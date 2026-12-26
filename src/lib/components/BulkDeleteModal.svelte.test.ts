/** The delete dialog of several chats or projects, and the chats' agent sessions. */
import { afterEach, describe, expect, it, vi } from "vitest";
import BulkDeleteModal from "./BulkDeleteModal.svelte";
import { renderWithApp, unmountRendered } from "./__tests__/renderWithApp.ts";
import { startedItem, stubStartedApi } from "./__tests__/startedApi.ts";

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (label: string) =>
	[...document.body.querySelectorAll("button")].find(
		(b) => b.textContent?.trim() === label
	) as HTMLButtonElement;

async function open(conversationIds?: string[], projects?: { projectIds: string[] }) {
	const ondelete = vi.fn().mockResolvedValue(undefined);
	await renderWithApp(
		BulkDeleteModal,
		{
			title: "Delete",
			body: "Sure?",
			ondelete,
			onclose: vi.fn(),
			conversationIds,
			...(projects ? { ...projects, checkbox: "Keep the chats" } : {}),
		},
		{ page: { data: { codeAgentsEnabled: true } } }
	);
	return { ondelete, sent: () => ondelete.mock.calls.map(([, sessions]) => sessions.agents) };
}
const settled = () => vi.waitFor(() => expect(button("Delete").disabled).toBe(false));

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("BulkDeleteModal", () => {
	it("asks about the chats and deletes their sessions with them by default", async () => {
		const api = stubStartedApi([startedItem("one"), startedItem("two")]);
		const { sent } = await open(["a".repeat(24), "b".repeat(24)]);
		await settled();
		expect(text()).toContain("These chats started 2 agent sessions.");
		expect(api.asked[0].get("conversationIds")).toBe(`${"a".repeat(24)},${"b".repeat(24)}`);
		expect(document.body.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
		button("Delete").click();
		await vi.waitFor(() => expect(sent()).toEqual(["delete"]));
	});

	it("sends keep once ticked", async () => {
		stubStartedApi([startedItem("one")]);
		const { sent } = await open(["a".repeat(24)]);
		await settled();
		document.body.querySelector<HTMLInputElement>("input[type=checkbox]")?.click();
		button("Delete").click();
		await vi.waitFor(() => expect(sent()).toEqual(["keep"]));
	});

	it("asks nothing when it deletes something else", async () => {
		const api = stubStartedApi([startedItem("one")]);
		const { sent } = await open();
		button("Delete").click();
		await vi.waitFor(() => expect(sent()).toEqual([undefined]));
		expect(api.asked).toHaveLength(0);
	});

	const projectIds = ["c".repeat(24), "d".repeat(24)];
	const boxes = () => [...document.body.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];

	it("lists the sessions of several projects together, with one checkbox for them", async () => {
		const api = stubStartedApi();
		api.byProject = {
			[projectIds[0]]: [startedItem("one")],
			[projectIds[1]]: [startedItem("two")],
		};
		const { sent } = await open(undefined, { projectIds });
		await settled();
		expect(text()).toContain("These projects' chats started 2 agent sessions.");
		expect(text()).toContain("Session one");
		expect(text()).toContain("Session two");
		expect(api.asked.map((q) => q.get("projectIds"))).toEqual([projectIds.join(",")]);
		// Keep the chats, and keep these sessions, both unticked.
		expect(boxes().map((box) => box.checked)).toEqual([false, false]);
		button("Delete").click();
		await vi.waitFor(() => expect(sent()).toEqual(["delete"]));
	});

	it("says nothing of sessions, and sends nothing, when the chats are kept", async () => {
		const api = stubStartedApi([startedItem("one")]);
		api.hold();
		const { sent, ondelete } = await open(undefined, { projectIds });
		boxes()[0].click();
		// The check is still out: kept chats do not wait for it.
		await settled();
		expect(boxes()).toHaveLength(1);
		expect(text()).not.toContain("agent session");
		button("Delete").click();
		await vi.waitFor(() => expect(sent()).toEqual([undefined]));
		expect(ondelete.mock.calls[0][0]).toBe(true);
	});
});
