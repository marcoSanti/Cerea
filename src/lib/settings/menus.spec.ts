/** Which screen an address opens, old addresses and mistyped ones included. */
import { describe, expect, it, vi } from "vitest";
vi.mock("$env/dynamic/public", () => ({ env: {} }));
import { adminTopic } from "./adminMenu";
import {
	agentAnchorAddress,
	localAnchorAddress,
	resourceKey,
	resourceScreen,
} from "./resourcesMenu";
import { settingsMenu, settingsTopic } from "./settingsMenu";

const all = { knowledge: true, memory: true, agents: true, local: true };
const key = (query: string, available = all) =>
	resourceKey(resourceScreen(new URL(`http://x/resources${query}`), available));

describe("Resources' addresses", () => {
	it("open the list, a screen, or an item's screen", () => {
		expect(key("")).toBeNull();
		expect(key("?tab=skills")).toBe("skills");
		expect(key("?id=some/model")).toBe("models");
		expect(key("?tab=agents&topic=computers")).toBe("agents-computers");
		expect(key("?tab=agents")).toBe("agents-reviewer");
		expect(key("?tab=agents&topic=nonsense")).toBe("agents-reviewer");
	});

	it("fall back to Models for what is mistyped or not on this deployment", () => {
		expect(key("?tab=nonsense")).toBe("models");
		expect(key("?tab=kb", { ...all, knowledge: false })).toBe("models");
		expect(key("?tab=memory", { ...all, memory: false })).toBe("models");
		expect(key("?tab=agents", { ...all, agents: false })).toBe("models");
	});

	it("open the approval model's page for the pages it took in", () => {
		for (const topic of ["rules", "policy", "reviewer"]) {
			expect(key(`?tab=agents&topic=${topic}`), topic).toBe("agents-reviewer");
		}
	});

	it("give Local connectors a screen of its own, and Remote connectors where it is not there", () => {
		expect(key("?tab=mcp")).toBe("mcp");
		expect(key("?tab=local")).toBe("local");
		expect(key("?tab=local", { ...all, local: false })).toBe("mcp");
	});

	it("send the address Local connectors had as a section to its screen", () => {
		const moved = (rest: string, available = all) =>
			localAnchorAddress(new URL(`http://x/resources${rest}`), available);
		expect(moved("?tab=mcp#on-your-machines")).toBe("/resources?tab=local");
		expect(moved("?tab=mcp#on-your-machines", { ...all, local: false })).toBeNull();
		expect(moved("?tab=mcp")).toBeNull();
		expect(moved("?tab=models#on-your-machines")).toBeNull();
	});

	it("send the anchors of the old Agents tab to their screens", () => {
		const moved = (rest: string) => agentAnchorAddress(new URL(`http://x/resources${rest}`));
		expect(moved("?tab=agents#relayed-coordination")).toBe("/resources?tab=agents&topic=computers");
		expect(moved("?tab=agents#local-agents")).toBe("/resources?tab=agents&topic=connectors");
		expect(moved("?tab=agents#auto-approval")).toBe("/resources?tab=agents&topic=reviewer");
		expect(moved("?tab=agents#other")).toBeNull();
		expect(moved("?tab=agents&topic=rules#local-agents")).toBeNull();
		expect(moved("?tab=models#local-agents")).toBeNull();
	});
});

it("Administration's addresses open the list or a screen", () => {
	expect(adminTopic("/admin")).toBeNull();
	expect(adminTopic("/admin/web")).toBe("web");
	expect(adminTopic("/admin/assistant/voice")).toBe("voice");
	expect(adminTopic("/admin/agents/review-log")).toBe("agents");
});

describe("Settings' list", () => {
	const keys = (options: Partial<Parameters<typeof settingsMenu>[0]>) =>
		settingsMenu({ signedIn: true, agents: true, usage: true, theme: "dark", ...options })
			.flatMap((group) => group.topics)
			.map((topic) => topic.key);

	it("offers only the screens that have something in them", () => {
		expect(keys({})).toEqual([
			"appearance",
			"language",
			"notifications",
			"chats",
			"shared-links",
			"review-log",
			"usage",
			"apps",
			"about",
		]);
		expect(keys({ signedIn: false, usage: false })).toEqual([
			"appearance",
			"language",
			"chats",
			"about",
		]);
		expect(keys({ agents: false })).not.toContain("review-log");
	});

	it("reads the screen from the address", () => {
		expect(settingsTopic("/settings")).toBeNull();
		expect(settingsTopic("/settings/chats")).toBe("chats");
	});
});
