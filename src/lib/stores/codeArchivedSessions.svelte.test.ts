/** Sessions of an archived chat are put away in the lists, until one works or needs the user. */
import { beforeEach, describe, expect, it } from "vitest";
import { codeDeviceList } from "#lib/stores/codeDeviceList.svelte.ts";
import { clearCodePanelCache, codeTreeCache } from "#lib/stores/codeTreeCache.svelte.ts";
import { listedInSidebar, visibleSessions } from "#lib/stores/codeComputers.svelte.ts";
import { clearSessionChats, sessionChats } from "#lib/stores/codeSessionChats.svelte.ts";
import type { CodeAgentSession } from "#lib/types/CodeAgent.ts";
import { spawnChain } from "#lib/utils/sessionMark.ts";

const session = (id: string, over: Partial<CodeAgentSession> = {}): CodeAgentSession => ({
	id,
	workspaceId: "w1",
	title: id,
	provider: "opencode",
	state: "idle",
	updatedAt: "2026-09-01T00:00:00Z",
	modeId: null,
	modelId: null,
	...over,
});

function computer(agents: CodeAgentSession[]) {
	codeTreeCache.trees = { d1: { workspaces: [], agents, off: false } };
	return agents;
}

const shown = (agents: CodeAgentSession[], open?: string) =>
	visibleSessions("d1", agents, open).map((a) => a.id);
const inList = (agents: CodeAgentSession[], id: string) =>
	listedInSidebar(`d1:${id}`, spawnChain("d1", id, agents));

beforeEach(() => {
	clearCodePanelCache();
	clearSessionChats();
	codeDeviceList.devices = [
		{ id: "d1", name: "Box", status: "paired", online: true },
	] as typeof codeDeviceList.devices;
	sessionChats.links = { "d1:archived": "old", "d1:live": "now" };
	sessionChats.archivedChats = { old: true };
	for (const id of ["archived", "child", "live", "free"]) sessionChats.asked[`d1:${id}`] = true;
});

describe("sessions of an archived chat", () => {
	const all = () => [
		session("archived"),
		session("sub", { parentId: "archived" }),
		session("child", { spawnedBy: { sessionId: "archived", title: "archived" } }),
		session("live"),
		session("free"),
	];

	it("leave the computer's list with what they started, and their subagents", () => {
		const agents = computer(all());
		expect(shown(agents)).toEqual(["live", "free"]);
		expect(inList(agents, "archived")).toBe(false);
		expect(inList(agents, "child")).toBe(false);
		expect(inList(agents, "free")).toBe(true);
	});

	it("come back when the chat is unarchived", () => {
		const agents = computer(all());
		sessionChats.archivedChats = {};
		expect(shown(agents)).toEqual(["archived", "sub", "child", "live", "free"]);
		// They are the chat's again, so not rows of their own.
		expect(inList(agents, "archived")).toBe(false);
	});

	it("stay while they work or need the user, in the list too", () => {
		for (const state of ["running", "waiting-permission"] as const) {
			const agents = computer([session("archived", { state }), session("free")]);
			expect(shown(agents)).toEqual(["archived", "free"]);
			expect(inList(agents, "archived")).toBe(true);
		}
	});

	it("keep the one on screen", () => {
		const agents = computer(all());
		expect(shown(agents, "archived")).toEqual(["archived", "sub", "live", "free"]);
	});

	it("are not put away once kept as their own", () => {
		const agents = computer(all());
		sessionChats.links = { "d1:live": "now" };
		sessionChats.detached = { "d1:archived": true };
		expect(shown(agents)).toEqual(["archived", "sub", "child", "live", "free"]);
		expect(inList(agents, "archived")).toBe(true);
	});
});
