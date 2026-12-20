/**
 * A chat with several agent cards on one machine asks the machine for its
 * sessions once per interval, not once per card.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import AgentSessionCard from "./AgentSessionCard.svelte";
import { codeDeviceList } from "#lib/stores/codeDeviceList.svelte.ts";
import { clearCodePanelCache } from "#lib/stores/codeTreeCache.svelte.ts";
import { resetCodeReauth } from "#lib/stores/codeReauth.svelte.ts";
import { MessageUpdateType, type MessageAgentSessionUpdate } from "#lib/types/MessageUpdate.ts";

const apiMock = vi.hoisted(() => ({
	listDevices: vi.fn(),
	listWorkspaces: vi.fn(),
	listAgents: vi.fn(),
	loadCodeStatus: vi.fn(async () => undefined),
}));
vi.mock("#lib/codeApi.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/codeApi.ts")>()),
	...apiMock,
}));

const ids = ["s1", "s2", "s3"];
function update(sessionId: string): MessageAgentSessionUpdate {
	return {
		type: MessageUpdateType.AgentSession,
		action: "started",
		deviceId: "d1",
		workspaceId: "w1",
		sessionId,
		title: `Session ${sessionId}`,
		labels: { device: "Studio", workspace: "cerea" },
	};
}

beforeEach(() => {
	clearCodePanelCache();
	resetCodeReauth();
	codeDeviceList.devices = [];
	codeDeviceList.loading = true;
	codeDeviceList.fetchedAt = 0;
	apiMock.listDevices
		.mockReset()
		.mockResolvedValue({ devices: [{ id: "d1", name: "Studio", status: "paired", online: true }] });
	apiMock.listWorkspaces.mockReset().mockResolvedValue({ workspaces: [] });
	// A real round trip takes time: the reads of one tick overlap, as on the wire.
	apiMock.listAgents.mockReset().mockImplementation(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20));
		return {
			agents: ids.map((id) => ({
				id,
				workspaceId: "w1",
				title: id,
				provider: "opencode",
				state: "running",
				updatedAt: "2026-11-04T10:00:00Z",
				modeId: null,
				modelId: null,
			})),
		};
	});
});
afterEach(() => vi.useRealTimers());

describe("three agent cards in one chat", () => {
	it("read the machine's sessions once per poll interval", async () => {
		// Only the interval and the clock are faked, so the mounts and the element
		// polling below still run on real time.
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
		const screens = await Promise.all(
			ids.map((id) =>
				renderWithApp(
					AgentSessionCard,
					{ update: update(id) },
					{ page: { data: { codeAgentsEnabled: true } } }
				)
			)
		);
		for (const i of ids.keys()) {
			await expect
				.element(screens[0].getByTestId("agent-session-state").nth(i))
				.toMatchTextContent("Working");
		}
		apiMock.listAgents.mockClear();
		apiMock.listDevices.mockClear();
		for (let tick = 0; tick < 60; tick++) {
			await vi.advanceTimersByTimeAsync(1_000);
			await new Promise((resolve) => setTimeout(resolve, 30));
		}
		const sessionReads = apiMock.listAgents.mock.calls.length;
		console.log(
			`MEASURE listAgents=${sessionReads} listDevices=${apiMock.listDevices.mock.calls.length} in 60s`
		);
		// 60 s / 8 s = 7 or 8 ticks; one read each, however many cards.
		expect(sessionReads).toBeGreaterThanOrEqual(7);
		expect(sessionReads).toBeLessThanOrEqual(8);
	});
});
