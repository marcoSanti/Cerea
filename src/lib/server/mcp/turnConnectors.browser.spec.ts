/**
 * The managed Playwright browser in a turn (ADR 0144): its tools are loaded from the start of the
 * turn, never behind `load_tools`, and its "Use in my chats" switch is on until the user turns it off.
 * One computer's browser at a time: the user's default when set, else the first ready one.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const state = vi.hoisted(() => ({
	views: [] as Array<Record<string, unknown>>,
	defaultDevice: undefined as string | undefined,
}));

vi.mock("#lib/server/codeEnabled.ts", () => ({ localConnectorsEnabled: () => true }));
vi.mock("./registry", () => ({ getMcpServers: () => [] }));
vi.mock("./local", async (orig) => ({
	...(await orig<typeof import("./local")>()),
	localConnectorViews: async () => state.views,
	resolveLocalSelection: async ({ connectorIds }: { connectorIds: string[] }) => ({
		servers: connectorIds.map((id) => ({
			name: `name-of-${id}`,
			url: `machine://${id.split(":")[1]}/${id.split(":")[2]}?user=u`,
		})),
		unavailable: [],
	}),
}));
vi.mock("#lib/server/browser/machineChoice.ts", () => ({
	mongoChoiceStore: { defaultDevice: async () => state.defaultDevice },
}));

import { collections, ready } from "#lib/server/database.ts";
import { mcpLocalsFor } from "./selection";
import { setSwitch, isDefaultOn } from "./deploymentModes";
import { localConnectorId } from "./localUrl";

beforeAll(async () => {
	await ready;
}, 30000);

const user = new ObjectId();
const laptop = new ObjectId().toString();
const desk = new ObjectId().toString();

const view = (device: string, server: string, name: string, st = "ready") => ({
	id: localConnectorId(device, server),
	name,
	enabled: true,
	local: { state: st, server, machine: name },
	tools: [{ name: "browser_navigate" }],
});

beforeEach(async () => {
	state.views = [];
	state.defaultDevice = undefined;
	await collections.connectorSwitches.deleteMany({ userId: user });
});

describe("the managed browser in a turn", () => {
	it("is on by default, like the files connector, and off for another local server", () => {
		expect(isDefaultOn(localConnectorId(laptop, "cerea-playwright"))).toBe(true);
		expect(isDefaultOn(localConnectorId(laptop, "notes"))).toBe(false);
	});

	it("has its tools loaded with nothing loaded by the assistant: no load_tools needed", async () => {
		state.views = [view(laptop, "cerea-playwright", "Browser · on Laptop")];
		const locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers.map((s) => s.url)).toEqual([
			`machine://${laptop}/cerea-playwright?user=u`,
		]);
		// Nothing is left in the catalogue for load_tools to bring in.
		expect(locals.connectors.filter((c) => !c.alwaysLoaded)).toEqual([]);
	});

	it("can still be turned off by the user, and is then not loaded", async () => {
		state.views = [view(laptop, "cerea-playwright", "Browser · on Laptop")];
		await setSwitch(user, localConnectorId(laptop, "cerea-playwright"), false);
		const locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers).toEqual([]);
		// Said, so the assistant can point at the switch.
		expect(locals.blocked).toEqual([
			{
				key: localConnectorId(laptop, "cerea-playwright"),
				name: "Browser · on Laptop",
				reason: "switched off",
			},
		]);
	});

	it("says nothing of the browser of a computer that paired itself, until it is turned on", async () => {
		const _id = new ObjectId();
		await collections.codeDevices.insertOne({ _id, userId: user, pairedVia: "hello" } as never);
		state.views = [view(_id.toString(), "cerea-playwright", "Browser · on Laptop")];
		const locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers).toEqual([]);
		expect(locals.blocked).toEqual([]);
		await collections.codeDevices.deleteOne({ _id });
	});

	it("does not mention a switched-off browser while another is on, or while it is offline", async () => {
		await setSwitch(user, localConnectorId(laptop, "cerea-playwright"), false);
		state.views = [
			view(laptop, "cerea-playwright", "Browser · on Laptop"),
			view(desk, "cerea-playwright", "Browser · on Desk"),
		];
		expect((await mcpLocalsFor({ loadedConnectors: [] }, user)).blocked).toEqual([]);
		state.views = [view(laptop, "cerea-playwright", "Browser · on Laptop", "offline")];
		expect((await mcpLocalsFor({ loadedConnectors: [] }, user)).blocked).toEqual([]);
	});

	it("loads only the default computer's browser when there are several, else the first", async () => {
		state.views = [
			view(laptop, "cerea-playwright", "Browser · on Laptop"),
			view(desk, "cerea-playwright", "Browser · on Desk"),
		];
		const first = [laptop, desk].sort()[0];
		let locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers.map((s) => s.url)).toEqual([
			`machine://${first}/cerea-playwright?user=u`,
		]);
		state.defaultDevice = desk;
		locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers.map((s) => s.url)).toEqual([`machine://${desk}/cerea-playwright?user=u`]);
	});

	it("leaves out a browser that is not ready, with no notice", async () => {
		state.views = [view(laptop, "cerea-playwright", "Browser · on Laptop", "offline")];
		const locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers).toEqual([]);
		expect(locals.connectors).toEqual([]);
	});

	it("does not load a local server that merely has the browser's name elsewhere", async () => {
		state.views = [view(laptop, "notes", "Browser · on Laptop")];
		const locals = await mcpLocalsFor({ loadedConnectors: [] }, user);
		expect(locals.servers).toEqual([]);
	});
});
