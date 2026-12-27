/**
 * What Administration → Assistant and its neighbours keep on the server: one `RemoteSetting` per
 * endpoint, shared by the list (which shows its value) and its screen.
 *
 * Browser only: nothing here is read while a page renders on the server, so no value can pass from
 * one administrator's request to another's.
 */
import { base } from "#lib/utils/base.ts";
import { m } from "#lib/paraglide/messages.js";
import { RemoteSetting } from "#lib/settings/remoteSetting.svelte.ts";
import type { FONT_IDS } from "#lib/utils/slides/themes.ts";

interface EnvAware {
	/** False when the service reads its configuration from the environment only. */
	configurable: boolean;
}
export interface SwitchSetting extends EnvAware {
	enabled: boolean;
}
export interface InstructionsSetting extends EnvAware {
	instructions: string;
	visible: boolean;
	max: number;
}
export interface ChatToolSetting {
	settings: {
		mode: "allow" | "auto";
		decisionModelId: string | null;
		threshold: number;
		instructions: string;
	};
	frame: { top: string; bottom: string; defaultInstructions: string };
	killSwitchOn: boolean;
	decisionModels: string[];
	catalogue: "ok" | "unreachable" | "no_gateway";
	limits: { instructionsMax: number; thresholdMin: number; thresholdMax: number };
}
export interface CompactionSetting extends EnvAware {
	percent: number;
	min: number;
	max: number;
}
export interface BrowserSetting extends EnvAware {
	enabled: boolean;
	max_file_mb?: number;
	sites_allow: string[];
	sites_deny: string[];
	limits: { maxFileMb?: { min: number; max: number } };
}
export type DictationMode = "browser" | "model" | "off";
export interface DictationSetting extends EnvAware {
	mode: DictationMode;
	legacyTranscription?: boolean;
}
export interface GatewayModelSetting {
	/** What is used now, and the administrator's own choice (null: the deployment default). */
	model: string | null;
	stored_model: string | null;
	available_models: string[];
	account_available?: boolean;
	account_reason?: string | null;
}
export interface ImagesSetting extends GatewayModelSetting {
	ask_first: boolean;
}
export interface SlidesSetting extends EnvAware {
	defaults: { font?: (typeof FONT_IDS)[number] | string; accent?: string; logo?: string };
}
export interface TitleModelSetting extends EnvAware {
	model: string | null;
	unused_model: string | null;
	available_models: { id: string; name: string; reasoning: boolean }[];
}
export interface HiddenModelsSetting extends EnvAware {
	models: {
		id: string;
		name: string;
		reasoning: boolean;
		hidden: boolean;
		env_unlisted: boolean;
		is_default: boolean;
	}[];
}

async function send<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await fetch(`${base}/api/v2/admin/${path}`, init);
	if (!response.ok) {
		const parsed = (await response.json().catch(() => null)) as { message?: string } | null;
		throw new Error(parsed?.message ?? m["admin.common.error_status"]({ status: response.status }));
	}
	return (await response.json()) as T;
}

function at<T extends object, P extends object = Partial<T>>(path: string, method = "PUT") {
	return new RemoteSetting<T, P>({
		read: () => send<T>(path),
		write: (patch) =>
			send<Partial<T>>(path, {
				method,
				headers: { "content-type": "application/json" },
				body: JSON.stringify(patch),
			}),
		sentence: (err, during) =>
			err instanceof Error && err.message
				? err.message
				: during === "read"
					? m["admin.common.read_failed"]()
					: m["admin.common.save_failed"](),
	});
}

const build = () => ({
	instructions: at<InstructionsSetting>("instructions"),
	subAgents: at<SwitchSetting>("delegation", "PATCH"),
	chatTools: at<ChatToolSetting, Partial<ChatToolSetting["settings"]>>("chat-tool-approval"),
	codeMode: at<SwitchSetting>("code-mode", "PATCH"),
	compaction: at<CompactionSetting>("compaction", "PATCH"),
	browser: at<BrowserSetting>("browser"),
	starters: at<SwitchSetting>("starters"),
	dictation: at<DictationSetting>("dictation", "PATCH"),
	transcription: at<GatewayModelSetting, { model: string | null }>("transcription"),
	images: at<ImagesSetting>("images"),
	slides: at<SlidesSetting, SlidesSetting["defaults"]>("slides"),
	titleModel: at<TitleModelSetting, { model: string | null }>("title-model"),
	hiddenModels: at<HiddenModelsSetting, { model: string; hidden: boolean }>("hidden-models"),
});

export type AdminSettings = ReturnType<typeof build>;

let settings = build();

export const adminSettings = (): AdminSettings => settings;

/** For tests: every one starts unread again. */
export function resetAdminSettings(): void {
	settings = build();
}
