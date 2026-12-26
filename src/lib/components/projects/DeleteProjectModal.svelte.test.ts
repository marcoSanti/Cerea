import { afterEach, describe, expect, it, vi } from "vitest";
import DeleteProjectModal from "./DeleteProjectModal.svelte";
import { renderWithApp, unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import { startedItem, stubStartedApi } from "#lib/components/__tests__/startedApi.ts";

const project = (over = {}) => ({
	id: "c".repeat(24),
	name: "Grant",
	hasSearchSpace: true,
	conversationCount: 4,
	shared: false,
	...over,
});

const text = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ");
const button = (el: Element, label: string) => {
	const b = [...el.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
	if (!b) throw new Error(`no ${label} button`);
	return b;
};

describe("DeleteProjectModal", () => {
	afterEach(async () => {
		await unmountRendered();
		vi.unstubAllGlobals();
		document.body.innerHTML = "";
	});

	it("deletes by default: no keepChats, memory and count named", async () => {
		const ondelete = vi.fn().mockResolvedValue(undefined);
		const { baseElement } = await renderWithApp(DeleteProjectModal, {
			project: project(),
			ondelete,
		});
		expect(text(baseElement)).toContain("Delete the project “Grant”?");
		expect(text(baseElement)).toContain("Its chats (4)");
		expect(text(baseElement)).toContain("search index");
		button(baseElement, "Delete").click();
		await vi.waitFor(() => expect(ondelete).toHaveBeenCalledWith(false, expect.anything()));
	});

	it("the checkbox keeps the chats and changes the chats line", async () => {
		const ondelete = vi.fn().mockResolvedValue(undefined);
		const { baseElement } = await renderWithApp(DeleteProjectModal, {
			project: project(),
			ondelete,
		});
		const box = baseElement.querySelector<HTMLInputElement>("input[type=checkbox]");
		expect(box?.checked).toBe(false);
		box?.click();
		await vi.waitFor(() => expect(text(baseElement)).toContain("move back to your normal list"));
		button(baseElement, "Delete").click();
		await vi.waitFor(() => expect(ondelete).toHaveBeenCalledWith(true, expect.anything()));
	});

	it("names the memory only with a search space, and members' chats only when shared", async () => {
		const { baseElement } = await renderWithApp(DeleteProjectModal, {
			project: project({ hasSearchSpace: false, shared: true }),
			ondelete: vi.fn(),
		});
		expect(text(baseElement)).not.toContain("search index");
		expect(text(baseElement)).toContain("Other users' chats");
		expect(text(baseElement)).not.toContain("Its chats (");
	});

	it("shows a failure inline and stays open", async () => {
		const onclose = vi.fn();
		const { baseElement } = await renderWithApp(DeleteProjectModal, {
			project: project(),
			onclose,
			ondelete: vi.fn().mockRejectedValue(new Error("Could not delete it.")),
		});
		button(baseElement, "Delete").click();
		await vi.waitFor(() => expect(text(baseElement)).toContain("Could not delete it."));
		expect(onclose).not.toHaveBeenCalled();
	});

	const agentsOn = { page: { data: { codeAgentsEnabled: true } } };
	const sentWith = (ondelete: ReturnType<typeof vi.fn>) =>
		ondelete.mock.calls.map(([, sessions]) => sessions.agents);

	it("lists the sessions of the project's chats, deleted by default", async () => {
		const api = stubStartedApi([startedItem("one")]);
		const ondelete = vi.fn().mockResolvedValue(undefined);
		const { baseElement } = await renderWithApp(
			DeleteProjectModal,
			{ project: project(), ondelete },
			agentsOn
		);
		await vi.waitFor(() =>
			expect(text(baseElement)).toContain("This project's chats started 1 agent session.")
		);
		expect(api.asked[0].get("projectIds")).toBe(project().id);
		await vi.waitFor(() => expect(button(baseElement, "Delete").disabled).toBe(false));
		button(baseElement, "Delete").click();
		await vi.waitFor(() => expect(sentWith(ondelete)).toEqual(["delete"]));
	});

	it("says nothing of sessions, and sends nothing, when the chats are kept", async () => {
		const api = stubStartedApi([startedItem("one")]);
		api.hold();
		const ondelete = vi.fn().mockResolvedValue(undefined);
		const { baseElement } = await renderWithApp(
			DeleteProjectModal,
			{ project: project(), ondelete },
			agentsOn
		);
		baseElement.querySelector<HTMLInputElement>("input[type=checkbox]")?.click();
		// The check is still out: kept chats do not wait for it.
		await vi.waitFor(() => expect(button(baseElement, "Delete").disabled).toBe(false));
		expect(text(baseElement)).not.toContain("agent session");
		button(baseElement, "Delete").click();
		await vi.waitFor(() => expect(sentWith(ondelete)).toEqual([undefined]));
	});
});
