/**
 * The list Resources is navigated by, with the current value of the agents' rows (ADR 0175).
 * `?tab=` is the screen, as it was when the screens were tabs; the agents' settings are several
 * screens, told apart by `?topic=`.
 */
import type { SettingsMenuGroup, SettingsTopic } from "#lib/settings/menu.ts";
import { agentSettings } from "#lib/settings/agentSettings.svelte.ts";
import { m } from "#lib/paraglide/messages.js";
import { base } from "#lib/utils/base.ts";
import { ON_YOUR_MACHINES_ID } from "#lib/utils/workspaceTabs.ts";
import IconMCP from "#lib/components/icons/IconMCP.svelte";
import LucideBoxes from "~icons/lucide/boxes";
import LucideBrain from "~icons/lucide/brain";
import LucideFileText from "~icons/lucide/file-text";
import LucideLaptop from "~icons/lucide/laptop";
import LucideLibrary from "~icons/lucide/library";
import LucideListChecks from "~icons/lucide/list-checks";
import LucideMonitorSmartphone from "~icons/lucide/monitor-smartphone";
import LucidePlug from "~icons/lucide/plug";
import LucideScale from "~icons/lucide/scale";
import LucideScrollText from "~icons/lucide/scroll-text";
import LucideSquareTerminal from "~icons/lucide/square-terminal";

const TABS = ["models", "memory", "kb", "skills", "mcp", "local"] as const;
export type ResourceTab = (typeof TABS)[number];
export const AGENT_TOPICS = [
	"sessions",
	"rules",
	"reviewer",
	"policy",
	"computers",
	"connectors",
] as const;
export type AgentTopic = (typeof AGENT_TOPICS)[number];

/** The sections the Agents tab had, by anchor, and the screens they are now. */
const AGENT_ANCHORS: Record<string, AgentTopic> = {
	"auto-approval": "rules",
	"relayed-coordination": "computers",
	"local-agents": "connectors",
};

export interface ResourcesAvailable {
	knowledge: boolean;
	memory: boolean;
	agents: boolean;
	/** Connectors on the user's own computers. */
	local: boolean;
}

/** What an address under `/resources` opens. */
export type ResourceScreen =
	{ kind: "list" } | { kind: "tab"; tab: ResourceTab } | { kind: "agents"; topic: AgentTopic };

/** What is read of an address: the browser's and the page state's URL both fit. */
type Address = { hash: string; searchParams: Pick<URLSearchParams, "get" | "has"> };

/**
 * Reads the address. A bare one is the list; a mistyped screen, or one this deployment does not
 * have, is Models (Remote connectors for Local connectors), and Agents without a topic is what
 * Auto may do.
 */
export function resourceScreen(url: Address, available: ResourcesAvailable): ResourceScreen {
	const tab = url.searchParams.get("tab");
	if (tab === "agents" && available.agents) {
		const topic = url.searchParams.get("topic");
		return {
			kind: "agents",
			topic: AGENT_TOPICS.find((key) => key === topic) ?? "rules",
		};
	}
	const opensAnItem = url.searchParams.has("id") || url.searchParams.has("custom");
	if (!tab && !opensAnItem) return { kind: "list" };
	const found = TABS.find((key) => key === tab);
	if (found === "local" && !available.local) return { kind: "tab", tab: "mcp" };
	const missing =
		!found || (found === "kb" && !available.knowledge) || (found === "memory" && !available.memory);
	return { kind: "tab", tab: missing ? "models" : found };
}

/** Where an old anchor of the Agents tab went, or null. The anchor never reaches the server. */
export function agentAnchorAddress(url: Address): string | null {
	if (url.searchParams.get("tab") !== "agents" || url.searchParams.has("topic")) return null;
	const topic = AGENT_ANCHORS[url.hash.slice(1)];
	return topic ? agentAddress(topic) : null;
}

/**
 * Where `?tab=mcp#on-your-machines`, the address Local connectors had as a section, goes now, or
 * null. The anchor never reaches the server.
 */
export function localAnchorAddress(url: Address, available: ResourcesAvailable): string | null {
	const old = url.searchParams.get("tab") === "mcp" && url.hash === `#${ON_YOUR_MACHINES_ID}`;
	return old && available.local ? resourceAddress("local") : null;
}

export const resourceAddress = (tab: ResourceTab) => `${base}/resources?tab=${tab}`;
export const agentAddress = (topic: AgentTopic) => `${base}/resources?tab=agents&topic=${topic}`;

/** The menu's `key` for a screen, or null on the list itself. */
export function resourceKey(screen: ResourceScreen): string | null {
	if (screen.kind === "list") return null;
	return screen.kind === "agents" ? `agents-${screen.topic}` : screen.tab;
}

const STEP = {
	deny: m["code.permission_mode.plan"],
	ask: m["code.permission_mode.ask"],
	auto: m["code.permission_mode.auto"],
	allow: m["code.permission_mode.allow"],
};

const onOff = (on: boolean) => (on ? m["settings.value.on"]() : m["settings.value.off"]());

const tab = (key: ResourceTab, label: string, icon: SettingsTopic["icon"]): SettingsTopic => ({
	key,
	href: resourceAddress(key),
	label,
	icon,
});

const agents = (
	key: AgentTopic,
	label: string,
	icon: SettingsTopic["icon"],
	value?: string | null
): SettingsTopic => ({ key: `agents-${key}`, href: agentAddress(key), label, icon, value });

export function resourcesMenu(
	available: ResourcesAvailable,
	/** The user's switch for agents that reach another of their computers. */
	otherComputers: boolean
): SettingsMenuGroup[] {
	const review = available.agents ? agentSettings().review.data?.settings : null;
	const connectors = available.agents ? agentSettings().connectors.data : null;
	return [
		{
			label: m["workspace.menu.chats"](),
			topics: [
				tab("models", m["workspace.tab.models"](), LucideBoxes),
				...(available.memory ? [tab("memory", m["workspace.tab.memory"](), LucideBrain)] : []),
				...(available.knowledge ? [tab("kb", m["workspace.tab.kb"](), LucideLibrary)] : []),
				tab("skills", m["workspace.tab.skills"](), LucideFileText),
				tab("mcp", m["workspace.tab.mcp"](), IconMCP),
				...(available.local ? [tab("local", m["workspace.tab.local"](), LucideLaptop)] : []),
			],
		},
		...(available.agents
			? [
					{
						label: m["workspace.menu.agents"](),
						topics: [
							agents(
								"sessions",
								m["workspace.agents.start_title"](),
								LucideSquareTerminal,
								review && STEP[review.sessionStartStep ?? "ask"]()
							),
							agents("rules", m["workspace.agents.title"](), LucideListChecks),
							agents(
								"reviewer",
								m["workspace.agents.reviewer_title"](),
								LucideScale,
								review && onOff(review.enabled)
							),
							agents(
								"policy",
								m["workspace.agents.policy_title"](),
								LucideScrollText,
								review &&
									(review.instructions.trim()
										? m["settings.value.custom"]()
										: m["settings.value.default"]())
							),
							agents(
								"computers",
								m["workspace.agents.relay.title"](),
								LucideMonitorSmartphone,
								onOff(otherComputers)
							),
							agents(
								"connectors",
								m["workspace.agents.local.title"](),
								LucidePlug,
								connectors &&
									(connectors.selected.length
										? String(connectors.selected.length)
										: m["settings.value.none"]())
							),
						],
					},
				]
			: []),
	];
}

export function loadResourcesMenu(available: ResourcesAvailable): void {
	if (!available.agents) return;
	void agentSettings().review.load();
	void agentSettings().connectors.load();
}
