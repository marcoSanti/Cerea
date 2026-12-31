/**
 * The list Administration is navigated by, with each row's current value (ADR 0175). The keys of
 * the Assistant's screens are the anchors its sections had when they were stacked on one page, so
 * an old `/admin/assistant#compaction` finds its screen.
 */
import type { SettingsMenuGroup, SettingsTopic } from "#lib/settings/menu.ts";
import { adminSettings, type GatewayModelSetting } from "#lib/settings/adminSettings.svelte.ts";
import { m } from "#lib/paraglide/messages.js";
import { base } from "#lib/utils/base.ts";
import LucideActivity from "~icons/lucide/activity";
import LucideAppWindow from "~icons/lucide/app-window";
import LucideBookOpen from "~icons/lucide/book-open";
import LucideCaptions from "~icons/lucide/captions";
import LucideDatabase from "~icons/lucide/database";
import LucideEyeOff from "~icons/lucide/eye-off";
import LucideFileText from "~icons/lucide/file-text";
import LucideFoldVertical from "~icons/lucide/fold-vertical";
import LucideGlobe from "~icons/lucide/globe";
import LucideImage from "~icons/lucide/image";
import LucideLightbulb from "~icons/lucide/lightbulb";
import LucideLink from "~icons/lucide/link";
import LucideMic from "~icons/lucide/mic";
import LucidePlug from "~icons/lucide/plug";
import LucidePresentation from "~icons/lucide/presentation";
import LucideScanText from "~icons/lucide/scan-text";
import LucideShield from "~icons/lucide/shield";
import LucideShieldCheck from "~icons/lucide/shield-check";
import LucideTerminal from "~icons/lucide/terminal";
import LucideUsers from "~icons/lucide/users";
import LucideWandSparkles from "~icons/lucide/wand-sparkles";

export const ASSISTANT_TOPICS = [
	"instructions",
	"sub-agents",
	"chat-tool-approval",
	"code-mode",
	"compaction",
	"browser",
	"starters",
	"titles",
	"hidden-models",
	"document-reader",
	"voice",
	"images",
	"slides",
] as const;
export type AssistantTopic = (typeof ASSISTANT_TOPICS)[number];

export const isAssistantTopic = (key: string): key is AssistantTopic =>
	(ASSISTANT_TOPICS as readonly string[]).includes(key);

export const assistantAddress = (topic: AssistantTopic) => `${base}/admin/assistant/${topic}`;

export const assistantLabel: Record<AssistantTopic, () => string> = {
	instructions: m["admin.instructions.title"],
	"sub-agents": m["admin.delegation.title"],
	"chat-tool-approval": m["admin.chat_tools.title"],
	"code-mode": m["admin.code_mode.title"],
	compaction: m["admin.compaction.title"],
	browser: m["admin.browser.title"],
	starters: m["admin.starters.title"],
	titles: m["admin.titles.title"],
	"hidden-models": m["admin.hidden_models.title"],
	"document-reader": m["admin.knowledge.extractor.label"],
	voice: m["admin.voice.title"],
	images: m["admin.images.title"],
	slides: m["admin.slides.title"],
};

const ICONS: Record<AssistantTopic, SettingsTopic["icon"]> = {
	instructions: LucideFileText,
	"sub-agents": LucideUsers,
	"chat-tool-approval": LucideShieldCheck,
	"code-mode": LucideTerminal,
	compaction: LucideFoldVertical,
	browser: LucideAppWindow,
	starters: LucideLightbulb,
	titles: LucideCaptions,
	"hidden-models": LucideEyeOff,
	"document-reader": LucideScanText,
	voice: LucideMic,
	images: LucideImage,
	slides: LucidePresentation,
};

const onOff = (value: { enabled: boolean } | null) =>
	value && (value.enabled ? m["settings.value.on"]() : m["settings.value.off"]());
/** A model's id without its provider, which is what tells one from another in a short row. */
const short = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const ownModel = (value: GatewayModelSetting | null) =>
	value && (value.stored_model ? short(value.stored_model) : m["settings.value.default"]());

function valueOf(topic: AssistantTopic): string | null {
	const settings = adminSettings();
	switch (topic) {
		case "instructions": {
			const { data } = settings.instructions;
			return (
				data &&
				(data.instructions.trim() ? m["settings.value.set"]() : m["settings.value.not_set"]())
			);
		}
		case "sub-agents":
			return onOff(settings.subAgents.data);
		case "chat-tool-approval": {
			const { data } = settings.chatTools;
			return (
				data &&
				(data.settings.mode === "auto"
					? m["admin.chat_tools.auto"]()
					: m["admin.chat_tools.allow"]())
			);
		}
		case "code-mode":
			return onOff(settings.codeMode.data);
		case "compaction": {
			const { data } = settings.compaction;
			return data && `${data.percent}%`;
		}
		case "browser":
			return onOff(settings.browser.data);
		case "starters":
			return onOff(settings.starters.data);
		case "titles": {
			const { data } = settings.titleModel;
			if (!data) return null;
			const chosen = data.available_models.find((model) => model.id === data.model);
			return data.model ? (chosen?.name ?? short(data.model)) : m["admin.titles.automatic"]();
		}
		case "hidden-models": {
			const { data } = settings.hiddenModels;
			if (!data) return null;
			const hidden = data.models.filter((model) => model.hidden || model.env_unlisted).length;
			return hidden ? String(hidden) : m["settings.value.none"]();
		}
		case "document-reader": {
			const { data } = settings.knowledge;
			return (
				data && (data.extractor_model ? short(data.extractor_model) : m["settings.value.none"]())
			);
		}
		case "voice": {
			const mode = settings.dictation.data?.mode;
			if (!mode) return null;
			return mode === "browser"
				? m["admin.voice.option.browser.title"]()
				: mode === "model"
					? m["admin.voice.option.model.title"]()
					: m["admin.voice.option.off.title"]();
		}
		case "images":
			return ownModel(settings.images.data);
		case "slides": {
			const { data } = settings.slides;
			return (
				data &&
				(Object.values(data.defaults).some(Boolean)
					? m["settings.value.custom"]()
					: m["settings.value.default"]())
			);
		}
	}
}

const assistant = (key: AssistantTopic): SettingsTopic => ({
	key,
	href: assistantAddress(key),
	label: assistantLabel[key](),
	icon: ICONS[key],
	value: valueOf(key),
});

const page = (
	key: string,
	label: string,
	icon: SettingsTopic["icon"],
	value?: string | null
): SettingsTopic => ({ key, href: `${base}/admin/${key}`, label, icon, value });

function keptFor(): string | null {
	const { data } = adminSettings().storage;
	return (
		data &&
		(data.retentionDays
			? m["admin.menu.days"]({ days: data.retentionDays })
			: m["admin.menu.forever"]())
	);
}

export function adminMenu(options: { knowledge: boolean }): SettingsMenuGroup[] {
	return [
		{
			label: m["admin.layout.section.assistant"](),
			topics: [
				assistant("instructions"),
				assistant("sub-agents"),
				assistant("chat-tool-approval"),
				assistant("code-mode"),
				assistant("compaction"),
				assistant("browser"),
				assistant("starters"),
			],
		},
		{
			label: m["admin.menu.models"](),
			topics: [
				assistant("titles"),
				assistant("hidden-models"),
				// The reader is part of the knowledge pipeline's settings, which are off with it.
				...(options.knowledge ? [assistant("document-reader")] : []),
			],
		},
		{
			label: m["admin.menu.media"](),
			topics: [assistant("voice"), assistant("images"), assistant("slides")],
		},
		{
			label: m["admin.menu.sources"](),
			topics: [
				// With the knowledge pipeline off there is nothing behind it (FeatureFlags.knowledgeEnabled).
				...(options.knowledge
					? [page("knowledge", m["admin.layout.section.knowledge"](), LucideBookOpen)]
					: []),
				page("web", m["admin.layout.section.web"](), LucideGlobe),
				page("connectors", m["admin.layout.section.connectors"](), LucidePlug),
				page("skills", m["admin.layout.section.skills"](), LucideWandSparkles),
			],
		},
		{
			label: m["admin.menu.system"](),
			topics: [
				page(
					"agents",
					m["admin.layout.section.agents"](),
					LucideShield,
					onOff(adminSettings().agentReview.data)
				),
				page("storage", m["admin.layout.section.storage"](), LucideDatabase, keptFor()),
				page("shared-links", m["share.admin.title"](), LucideLink),
				page("services", m["admin.layout.section.services"](), LucideActivity),
			],
		},
	];
}

/** Reads what the rows show. A row whose value cannot be read has none; its screen says why. */
export function loadAdminMenu(options: { knowledge: boolean }): void {
	const s = adminSettings();
	for (const setting of [
		s.instructions,
		s.subAgents,
		s.chatTools,
		s.codeMode,
		s.compaction,
		s.browser,
		s.starters,
		s.titleModel,
		s.hiddenModels,
		...(options.knowledge ? [s.knowledge] : []),
		s.dictation,
		s.images,
		s.slides,
		s.agentReview,
		s.storage,
	]) {
		void setting.load();
	}
}

/**
 * The menu's `key` for an address under `/admin`, or null on the list itself. (The bare
 * `/admin/assistant` only passes an old address on: it is no row, and not the list either.)
 */
export function adminTopic(pathname: string): string | null {
	const [section, topic] = pathname.slice(`${base}/admin`.length).split("/").filter(Boolean);
	if (!section) return null;
	return section === "assistant" ? (topic ?? section) : section;
}
