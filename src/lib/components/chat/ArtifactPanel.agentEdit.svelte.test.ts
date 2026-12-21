/* eslint-disable @typescript-eslint/no-non-null-assertion -- assertions on values the test just created */
import ArtifactPanel from "./ArtifactPanel.svelte";
import { renderWithApp } from "../__tests__/renderWithApp";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { page as browserPage } from "vitest/browser";
import { sidePane } from "#lib/stores/sidePane.svelte.ts";
import type { ArtifactRegistry, ArtifactVersion } from "#lib/utils/artifacts.ts";
import type { FileArtifactRegistry } from "#lib/utils/fileArtifacts.ts";
import { AgentEditRefused, type AgentEditHooks } from "#lib/utils/agentEdit.ts";

// A file an agent showed, edited by the chat's own editors and written back to the computer
// (ADR 0150 item 4). The panel is mounted as the agent view mounts it: the code page, no chat.

beforeEach(async () => {
	sidePane.reset();
	await browserPage.viewport(1280, 800);
});
afterEach(() => {
	vi.restoreAllMocks();
	sidePane.reset();
});

const emptyFiles: FileArtifactRegistry = { artifacts: new Map() };

function shown(
	type: "markdown" | "table",
	content: string,
	over: Partial<ArtifactVersion> = {}
): ArtifactRegistry {
	const v: ArtifactVersion = {
		identifier: "show:notes",
		type,
		title: "notes",
		content,
		complete: true,
		op: "create",
		version: 1,
		messageId: "presented:c1",
		agentOn: "Studio",
		presented: { path: "notes" },
		...over,
	};
	return {
		artifacts: new Map([[v.identifier, { identifier: v.identifier, versions: [v] }]]),
		byMessageOp: new Map(),
		streaming: undefined,
	};
}

function hooks(over: Partial<AgentEditHooks> = {}): AgentEditHooks {
	return {
		canEdit: () => "csv",
		save: vi.fn(async () => undefined),
		reload: vi.fn(async () => undefined),
		...over,
	};
}

function mount(registry: ArtifactRegistry, agentEdit?: AgentEditHooks) {
	sidePane.openArtifact("show:notes");
	return renderWithApp(
		ArtifactPanel,
		{ registry, fileRegistry: emptyFiles, items: [], agentEdit },
		// The code page: no conversation in the route.
		{ page: { route: { id: "/code" }, params: {}, data: {} } }
	);
}

describe("Edit on a file an agent showed", () => {
	it("is offered on a table only where the hooks say so", async () => {
		const on = await mount(shown("table", "a,b\n1,2\n"), hooks());
		await expect.element(on.getByTestId("table-edit")).toBeVisible();
		await on.unmount();
		const off = await mount(shown("table", "a,b\n1,2\n"), hooks({ canEdit: () => null }));
		await vi.waitFor(() => expect(off.getByTestId("table-edit").query()).toBeNull());
		await off.unmount();
		const none = await mount(shown("table", "a,b\n1,2\n"));
		await vi.waitFor(() => expect(none.getByTestId("table-edit").query()).toBeNull());
	});

	it("is offered on a document where the hooks say so, and the chat's editor opens in the panel", async () => {
		const screen = await mount(shown("markdown", "# Plan\n"), hooks({ canEdit: () => "markdown" }));
		await expect.element(screen.getByTestId("artifact-edit-button")).toBeVisible();
		await screen.getByTestId("artifact-edit-button").click();
		await expect.element(screen.getByTestId("artifact-editor")).toBeVisible();
		await vi.waitFor(
			() =>
				expect(screen.getByTestId("artifact-editor").element().getAttribute("data-state")).toBe(
					"ready"
				),
			{ timeout: 15_000 }
		);
	});

	it("is not offered on a document when the hooks do not take it (no Edit button)", async () => {
		const screen = await mount(shown("markdown", "# Plan\n"), hooks({ canEdit: () => null }));
		await vi.waitFor(() => expect(screen.getByTestId("artifact-edit-button").query()).toBeNull());
	});

	it("saves the table through the hooks, one session for the editing", async () => {
		const agent = hooks();
		const screen = await mount(shown("table", "a,b\n1,2\n"), agent);
		await screen.getByTestId("table-edit").click();
		const cell = screen.getByRole("textbox").nth(2);
		await cell.fill("9");
		await screen.getByTestId("table-edit-done").click();
		await vi.waitFor(() => expect(agent.save).toHaveBeenCalledTimes(1));
		const [identifier, content, session] = vi.mocked(agent.save).mock.calls[0];
		expect(identifier).toBe("show:notes");
		expect(content).toContain("9");
		expect(session).toBeTruthy();
		expect(screen.getByTestId("agent-edit-failed").query()).toBeNull();
	});

	it("shows a conflict as one, keeps the edit open, and offers the current file", async () => {
		const agent = hooks({
			save: vi.fn(async () => {
				throw new AgentEditRefused("conflict");
			}),
		});
		const screen = await mount(shown("table", "a,b\n1,2\n"), agent);
		await screen.getByTestId("table-edit").click();
		await screen.getByRole("textbox").nth(2).fill("9");
		await screen.getByTestId("table-edit-done").click();
		const banner = screen.getByTestId("agent-edit-failed");
		await expect.element(banner).toBeVisible();
		expect(banner.element().getAttribute("data-reason")).toBe("conflict");
		expect(banner.element().textContent).toContain("changed on the computer");
		// the edit stays open with what the user typed: nothing was overwritten, nothing is lost
		await expect.element(screen.getByTestId("table-edit-done")).toBeVisible();
		await screen.getByTestId("agent-edit-reload").click();
		await vi.waitFor(() => expect(agent.reload).toHaveBeenCalledWith("show:notes"));
		await vi.waitFor(() => expect(screen.getByTestId("agent-edit-failed").query()).toBeNull());
	});

	it("says plainly that the computer is offline, with no way to queue the save", async () => {
		const agent = hooks({
			save: vi.fn(async () => {
				throw new AgentEditRefused("offline");
			}),
		});
		const screen = await mount(shown("table", "a,b\n1,2\n"), agent);
		await screen.getByTestId("table-edit").click();
		await screen.getByRole("textbox").nth(2).fill("9");
		await screen.getByTestId("table-edit-done").click();
		const banner = screen.getByTestId("agent-edit-failed");
		await expect.element(banner).toBeVisible();
		expect(banner.element().textContent).toContain("offline");
		expect(screen.getByTestId("agent-edit-reload").query()).toBeNull();
	});

	it("labels the user's own version as theirs", async () => {
		const screen = await mount({
			artifacts: new Map([
				[
					"show:notes",
					{
						identifier: "show:notes",
						versions: [
							{
								identifier: "show:notes",
								type: "table",
								title: "notes",
								content: "a\n1\n",
								complete: true,
								op: "create",
								version: 1,
								messageId: "presented:c1",
								agentOn: "Studio",
							},
							{
								identifier: "show:notes",
								type: "table",
								title: "notes",
								content: "a\n2\n",
								complete: true,
								op: "create",
								version: 2,
								messageId: "presented:c1",
								author: "user",
							},
						],
					},
				],
			]),
			byMessageOp: new Map(),
			streaming: undefined,
		});
		await expect.element(screen.getByTestId("version-author")).toHaveTextContent("Your edits");
	});
});
