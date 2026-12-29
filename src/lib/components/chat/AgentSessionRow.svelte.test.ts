/**
 * A coding-agent session in the chat's side pane: its facts, its state from the
 * same /code data the card reads, the link into /code, and the /code archive and
 * delete operations behind the row's menu.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import AgentSessionRow from "./AgentSessionRow.svelte";
import DeliverablesPanel from "./DeliverablesPanel.svelte";
import AgentSessionCard from "./AgentSessionCard.svelte";
import { sidePane } from "#lib/stores/sidePane.svelte.ts";
import {
	codeDeviceList,
	dropCodeDevice,
	refreshCodeDevices,
} from "#lib/stores/codeDeviceList.svelte.ts";
import {
	clearCodePanelCache,
	loadDeviceTree,
	TREE_POLL_MS,
} from "#lib/stores/codeTreeCache.svelte.ts";
import { codeAsks } from "#lib/stores/codeAsks.svelte.ts";
import { resetCodeReauth } from "#lib/stores/codeReauth.svelte.ts";
import { clearSessionChats, sessionChats } from "#lib/stores/codeSessionChats.svelte.ts";
import { agentSessionRemovals } from "#lib/stores/agentSessionRemovals.svelte.ts";
import { MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import type { ChatAgentSession } from "#lib/utils/agentSessions.ts";

const apiMock = vi.hoisted(() => ({
	listDevices: vi.fn(),
	listWorkspaces: vi.fn(),
	listAgents: vi.fn(),
	loadCodeStatus: vi.fn(async () => undefined),
	archiveAgent: vi.fn(),
	deleteAgent: vi.fn(),
	detachAgent: vi.fn(),
	listSessionChats: vi.fn(),
}));

vi.mock("#lib/codeApi.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/codeApi.ts")>()),
	...apiMock,
}));

const SESSION: ChatAgentSession = {
	deviceId: "d1",
	workspaceId: "w1",
	sessionId: "ses 1",
	title: "Fix the flaky login test",
	device: "Studio laptop",
	workspace: "cerea",
	started: true,
	at: "2026-12-03T10:00:00.000Z",
};

function agent(state: string) {
	return {
		id: "ses 1",
		workspaceId: "w1",
		title: SESSION.title,
		provider: "opencode",
		state,
		updatedAt: "2026-12-03T10:00:00Z",
		modeId: null,
		modelId: null,
	};
}

type Machine = { id: string; online: boolean };
function machines(devices: Machine[], connectorsOnly: Machine[] = []) {
	const named = (d: Machine) => ({ ...d, name: "Studio laptop", status: "paired" });
	apiMock.listDevices.mockResolvedValue({
		devices: devices.map(named),
		connectorsOnly: connectorsOnly.map(named),
	});
}

const data = { codeAgentsEnabled: true };
const mountRow = (enabled = true) =>
	renderWithApp(
		AgentSessionRow,
		{ session: SESSION },
		{ page: { data: { codeAgentsEnabled: enabled } } }
	);

function renderPanel() {
	sidePane.openLibrary();
	return renderWithApp(
		DeliverablesPanel,
		{ items: [], agentSessions: [SESSION] },
		{ page: { route: { id: "/conversation/[id]" }, params: { id: "c1" }, data } }
	);
}

beforeEach(() => {
	clearCodePanelCache();
	clearSessionChats();
	resetCodeReauth();
	codeDeviceList.devices = [];
	codeDeviceList.connectorsOnly = [];
	codeDeviceList.loading = true;
	codeDeviceList.fetchedAt = 0;
	for (const key of Object.keys(agentSessionRemovals)) delete agentSessionRemovals[key];
	Object.values(apiMock).forEach((f) => f.mockReset());
	apiMock.loadCodeStatus.mockResolvedValue(undefined);
	apiMock.listSessionChats.mockResolvedValue({ links: [] });
	apiMock.listWorkspaces.mockResolvedValue({ workspaces: [] });
	apiMock.listAgents.mockResolvedValue({ agents: [agent("running")] });
	globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ files: [] }))) as never;
});

/**
 * Waits for the panel's own reads (the files, then the background tasks, which this stub fails):
 * each moves the rows when it lands, and a click on its way then misses the row's menu.
 */
async function settled(screen: Awaited<ReturnType<typeof renderPanel>>) {
	await expect.element(screen.getByRole("button", { name: "Reload files" })).toBeEnabled();
	await expect.element(screen.getByTestId("background-work-failed")).toBeVisible();
}

describe("AgentSessionRow", () => {
	it("shows the title, computer, workspace, tile and state, and opens it in Agents", async () => {
		machines([{ id: "d1", online: true }]);
		const screen = await mountRow();
		await expect.element(screen.getByText(SESSION.title)).toBeVisible();
		await expect
			.element(screen.getByTestId("agent-session-row-route"))
			.toMatchTextContent("Studio laptop › cerea");
		await expect
			.element(screen.getByTestId("artifact-type-icon"))
			.toHaveAttribute("data-tag", "AGENT");
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
		await expect
			.element(screen.getByRole("link", { name: /Open session/ }))
			.toHaveAttribute("href", "/code?device=d1&ws=w1&agent=ses%201");
	});

	it("says Ended when the computer no longer lists the session", async () => {
		machines([{ id: "d1", online: true }]);
		apiMock.listAgents.mockResolvedValue({ agents: [] });
		const screen = await mountRow();
		await expect.element(screen.getByTestId("agent-session-row-state")).toMatchTextContent("Ended");
	});

	it("is offline, with no link or menu, on a computer no longer used for agents", async () => {
		machines([], [{ id: "d1", online: true }]);
		const screen = await mountRow();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Offline");
		expect(screen.baseElement.querySelector("a")).toBeNull();
		expect(screen.baseElement.querySelector('[aria-haspopup="menu"]')).toBeNull();
	});

	it("is the record only without /code for this user", async () => {
		const screen = await mountRow(false);
		await expect.element(screen.getByText(SESSION.title)).toBeVisible();
		expect(screen.baseElement.querySelector("a")).toBeNull();
		expect(screen.baseElement.querySelector('[data-testid="agent-session-row-state"]')).toBeNull();
	});
});

describe("Agent sessions section: what the computer confirms", () => {
	it("drops a row the computer's fresh list no longer holds (removed elsewhere)", async () => {
		machines([{ id: "d1", online: true }]);
		apiMock.listAgents.mockResolvedValue({ agents: [] });
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
		expect(agentSessionRemovals["d1:ses 1"]).toBe("gone");
	});

	it("drops the row of a removed computer, whatever a new one is called, and brings it back if a newer list has it", async () => {
		// Paired again: the same name, another id.
		machines([{ id: "d2", online: true }]);
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
		await expect.element(screen.getByText("No files yet")).toBeVisible();
		machines([{ id: "d1", online: false }]);
		await refreshCodeDevices();
		await expect.element(screen.getByTestId("agent-session-row")).toBeVisible();
	});

	it("drops the row when the last computer is removed", async () => {
		machines([{ id: "d1", online: false }]);
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("agent-session-row")).toBeVisible();
		dropCodeDevice("d1");
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
	});

	it("keeps the row while the computers cannot be read, and on one no longer used for agents", async () => {
		apiMock.listDevices.mockRejectedValue(new Error("unreachable"));
		const screen = await renderPanel();
		await vi.waitFor(() => expect(codeDeviceList.loading).toBe(false));
		await expect.element(screen.getByTestId("agent-session-row")).toBeVisible();
		machines([], [{ id: "d1", online: true }]);
		await refreshCodeDevices();
		expect(codeDeviceList.fetchedAt).toBeGreaterThan(0);
		await expect.element(screen.getByTestId("agent-session-row")).toBeVisible();
	});

	it("keeps the row, with its state, while its computer is offline", async () => {
		machines([{ id: "d1", online: false }]);
		apiMock.listAgents.mockResolvedValue({ agents: [] });
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Offline");
		expect(apiMock.listAgents).not.toHaveBeenCalled();
		expect(agentSessionRemovals["d1:ses 1"]).toBeUndefined();
	});

	it("keeps the row when the computer cannot be read", async () => {
		machines([{ id: "d1", online: true }]);
		apiMock.listAgents.mockRejectedValue(new Error("unreachable"));
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("agent-session-row")).toBeVisible();
		await vi.waitFor(() => expect(apiMock.listAgents).toHaveBeenCalled());
		expect(agentSessionRemovals["d1:ses 1"]).toBeUndefined();
	});

	it("keeps a row the computer still lists", async () => {
		machines([{ id: "d1", online: true }]);
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
		expect(agentSessionRemovals["d1:ses 1"]).toBeUndefined();
	});
});

describe("Background work section: agent sessions", () => {
	async function openMenu(item: "archive" | "delete") {
		machines([{ id: "d1", online: true }]);
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
		await settled(screen);
		await screen.getByRole("button", { name: /Manage Fix the flaky login test/ }).click();
		await screen.getByTestId(`agent-session-row-${item}`).click();
		return screen;
	}

	it("groups sessions under the Background work heading and drops the empty state", async () => {
		machines([{ id: "d1", online: true }]);
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("background-work-heading"))
			.toMatchTextContent("Background work");
		await expect.element(screen.getByText("No files yet")).not.toBeInTheDocument();
	});

	it("archives through the /code operation after the same confirmation", async () => {
		apiMock.archiveAgent.mockResolvedValue({ ok: true });
		const screen = await openMenu("archive");
		await expect.element(screen.getByText(/Archiving a session deletes it for good/)).toBeVisible();
		await screen.getByRole("button", { name: "Archive session" }).click();
		await vi.waitFor(() => expect(apiMock.archiveAgent).toHaveBeenCalledWith("d1", "ses 1"));
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
		expect(agentSessionRemovals["d1:ses 1"]).toBe("archived");
	});

	it("deletes through the /code operation and the item disappears", async () => {
		apiMock.deleteAgent.mockResolvedValue({ ok: true });
		const screen = await openMenu("delete");
		await screen.getByRole("button", { name: "Delete session" }).click();
		await vi.waitFor(() => expect(apiMock.deleteAgent).toHaveBeenCalledWith("d1", "ses 1"));
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
		expect(agentSessionRemovals["d1:ses 1"]).toBe("deleted");
	});

	it("keeps the item and shows the computer's refusal when it cannot be reached", async () => {
		apiMock.archiveAgent.mockRejectedValue(new Error("Studio laptop is offline"));
		const screen = await openMenu("archive");
		await screen.getByRole("button", { name: "Archive session" }).click();
		await expect.element(screen.getByText("Studio laptop is offline")).toBeVisible();
		expect(agentSessionRemovals["d1:ses 1"]).toBeUndefined();
	});
});

describe("Completed: finished agent sessions", () => {
	const finish = (state = "idle", over: object = {}) =>
		apiMock.listAgents.mockResolvedValue({ agents: [{ ...agent(state), ...over }] });
	const reread = () => loadDeviceTree("d1", { force: true });

	afterEach(() => {
		vi.useRealTimers();
		dateNow?.mockRestore();
		codeAsks.items = [];
	});
	let dateNow: { mockRestore: () => void } | undefined;

	beforeEach(() => {
		machines([{ id: "d1", online: true }]);
		codeAsks.items = [];
	});

	it("folds a finished one, and shows it again when it works", async () => {
		finish();
		const screen = await renderPanel();
		const toggle = screen.getByRole("button", { name: "Completed (1)" });
		await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
		await expect.element(screen.getByText("No files yet")).not.toBeInTheDocument();
		await toggle.click();
		await expect
			.element(screen.getByTestId("completed-entries").getByTestId("agent-session-row-state"))
			.toMatchTextContent("Idle");

		finish("running");
		await reread();
		await expect.element(screen.getByTestId("completed-toggle")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
	});

	it("drops one that was deleted elsewhere while it was folded", async () => {
		finish();
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("completed-toggle")).toBeVisible();
		apiMock.listAgents.mockResolvedValue({ agents: [] });
		await reread();
		await expect.element(screen.getByTestId("completed-toggle")).not.toBeInTheDocument();
		expect(agentSessionRemovals["d1:ses 1"]).toBe("gone");
		await expect.element(screen.getByTestId("agent-session-row")).not.toBeInTheDocument();
	});

	it("goes on reading the computer while the panel is open", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		finish();
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("completed-toggle")).toBeVisible();
		finish("running");
		await vi.advanceTimersByTimeAsync(TREE_POLL_MS);
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
	});

	it("keeps the computer read while the session has no row", async () => {
		finish();
		await reread();
		apiMock.listAgents.mockClear();
		// Known to be finished before the panel opens, so no row is ever drawn to ask.
		dateNow = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
		codeDeviceList.devices = [{ id: "d1", name: "Studio laptop", online: true } as never];
		finish("running");
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
	});

	it.each([
		["waits for the user", "waiting-permission", {}],
		["failed", "error", {}],
		["has a subagent at work", "idle", { childSummary: { running: 1, waiting: 0 } }],
		["has a subagent that waits", "idle", { childSummary: { running: 0, waiting: 1 } }],
	])("keeps one that %s in view", async (_what, state, over) => {
		finish(state, over);
		const screen = await renderPanel();
		await vi.waitFor(() => expect(apiMock.listAgents).toHaveBeenCalled());
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.not.toMatchTextContent("Checking");
		await expect.element(screen.getByTestId("agent-session-row")).toBeVisible();
		await expect.element(screen.getByTestId("completed-toggle")).not.toBeInTheDocument();
	});

	it("keeps one with a question pending in view", async () => {
		finish();
		codeAsks.items = [{ deviceId: "d1", sessionId: "ses 1", request: { id: "r1" } } as never];
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Needs you");
		await expect.element(screen.getByTestId("completed-toggle")).not.toBeInTheDocument();
		codeAsks.items = [];
	});

	it("leaves a finished one folded when its computer goes offline", async () => {
		finish();
		const screen = await renderPanel();
		await expect.element(screen.getByTestId("completed-toggle")).toBeVisible();
		codeDeviceList.devices = codeDeviceList.devices.map((d) => ({ ...d, online: false }));
		await screen.getByTestId("completed-toggle").click();
		await expect
			.element(screen.getByTestId("completed-entries").getByTestId("agent-session-row-state"))
			.toMatchTextContent("Offline");
	});

	it("does not close the delete question when the session finishes meanwhile", async () => {
		finish("running");
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
		await settled(screen);
		await screen.getByRole("button", { name: /Manage Fix the flaky login test/ }).click();
		await screen.getByTestId("agent-session-row-delete").click();
		finish();
		await reread();
		await expect.element(screen.getByRole("button", { name: "Delete session" })).toBeVisible();
		await screen.getByRole("button", { name: "Cancel" }).click();
		await expect.element(screen.getByRole("button", { name: "Completed (1)" })).toBeVisible();
	});
});

describe("Keep as its own session, from the chat's row", () => {
	async function menu() {
		machines([{ id: "d1", online: true }]);
		const screen = await renderPanel();
		await expect
			.element(screen.getByTestId("agent-session-row-state"))
			.toMatchTextContent("Working");
		await settled(screen);
		await screen.getByRole("button", { name: /Manage Fix the flaky login test/ }).click();
		await expect.element(screen.getByTestId("agent-session-row-delete")).toBeVisible();
		return screen;
	}

	it("is offered for a session the chat owns, and lets it go", async () => {
		sessionChats.links = { "d1:ses 1": "c1" };
		apiMock.detachAgent.mockResolvedValue(undefined);
		const screen = await menu();
		await screen.getByTestId("agent-session-row-keep").click();
		await vi.waitFor(() => expect(apiMock.detachAgent).toHaveBeenCalledWith("d1", "ses 1"));
		await vi.waitFor(() => expect(apiMock.listSessionChats).toHaveBeenCalled());
	});

	it("is not offered for one with no owner", async () => {
		const screen = await menu();
		expect(screen.baseElement.querySelector('[data-testid="agent-session-row-keep"]')).toBeNull();
	});
});

describe("AgentSessionCard after a removal", () => {
	it("reads Archived and offers no link once the session was archived from the panel", async () => {
		agentSessionRemovals["d1:ses 1"] = "archived";
		const screen = await renderWithApp(
			AgentSessionCard,
			{
				update: {
					type: MessageUpdateType.AgentSession,
					action: "started",
					deviceId: "d1",
					workspaceId: "w1",
					sessionId: "ses 1",
					title: SESSION.title,
					labels: { device: "Studio laptop", workspace: "cerea" },
				},
			},
			{ page: { data } }
		);
		await expect
			.element(screen.getByTestId("agent-session-removed"))
			.toMatchTextContent("Archived");
		expect(screen.baseElement.querySelector("a")).toBeNull();
	});

	it("reads No longer on this computer once a fresh list lacks the session", async () => {
		machines([{ id: "d1", online: true }]);
		apiMock.listAgents.mockResolvedValue({ agents: [] });
		const screen = await renderWithApp(
			AgentSessionCard,
			{
				update: {
					type: MessageUpdateType.AgentSession,
					action: "prompted",
					deviceId: "d1",
					workspaceId: "w1",
					sessionId: "ses 1",
					title: SESSION.title,
					labels: { device: "Studio laptop", workspace: "cerea" },
				},
			},
			{ page: { data } }
		);
		await expect
			.element(screen.getByTestId("agent-session-removed"))
			.toMatchTextContent("No longer on this computer");
		expect(screen.baseElement.querySelector("a")).toBeNull();
	});
});
