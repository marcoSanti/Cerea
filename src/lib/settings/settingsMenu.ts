/** The list Settings is navigated by, with each row's current value (ADR 0175). */
import type { SettingsMenuGroup, SettingsTopic } from "#lib/settings/menu.ts";
import type { ThemePreference } from "#lib/switchTheme.ts";
import { localeLabel } from "#lib/i18n/locale.ts";
import { getLocale } from "#lib/paraglide/runtime.js";
import { m } from "#lib/paraglide/messages.js";
import { base } from "#lib/utils/base.ts";
import LucideAppWindow from "~icons/lucide/app-window";
import LucideBell from "~icons/lucide/bell";
import LucideCircleCheck from "~icons/lucide/circle-check";
import LucideGauge from "~icons/lucide/gauge";
import LucideInfo from "~icons/lucide/info";
import LucideLanguages from "~icons/lucide/languages";
import LucideLink from "~icons/lucide/link";
import LucideMessagesSquare from "~icons/lucide/messages-square";
import LucidePalette from "~icons/lucide/palette";

const THEMES: Record<ThemePreference, () => string> = {
	system: m["settings.application.theme.option.system"],
	light: m["settings.application.theme.option.light"],
	dark: m["settings.application.theme.option.dark"],
};

const topic = (
	key: string,
	label: string,
	icon: SettingsTopic["icon"],
	value?: string | null
): SettingsTopic => ({ key, href: `${base}/settings/${key}`, label, icon, value });

/** Only what exists: a row leading to an empty screen is worse than a row that is not there. */
export function settingsMenu(options: {
	/** Notifications, apps and shared links are a user's: none in an anonymous session. */
	signedIn: boolean;
	agents: boolean;
	usage: boolean;
	theme: ThemePreference | null;
}): SettingsMenuGroup[] {
	const { signedIn } = options;
	return [
		{
			label: m["settings.menu.app"](),
			topics: [
				topic(
					"appearance",
					m["settings.application.appearance.heading"](),
					LucidePalette,
					options.theme && THEMES[options.theme]()
				),
				topic("language", m["settings.menu.language"](), LucideLanguages, localeLabel(getLocale())),
				...(signedIn
					? [topic("notifications", m["settings.tabs.notifications"](), LucideBell)]
					: []),
			],
		},
		{
			label: m["settings.menu.work"](),
			topics: [
				topic("chats", m["settings.menu.chats"](), LucideMessagesSquare),
				// It stays when sharing is off, so that links can still be revoked (ADR 0120).
				...(signedIn ? [topic("shared-links", m["settings.tabs.shared_links"](), LucideLink)] : []),
				// The Auto reviewer's decisions for the user's own requests.
				...(signedIn && options.agents
					? [topic("review-log", m["settings.tabs.review_log"](), LucideCircleCheck)]
					: []),
			],
		},
		{
			label: m["settings.menu.account"](),
			topics: [
				// A deployment without Pystino has no usage to show (FeatureFlags.usageEnabled).
				...(options.usage ? [topic("usage", m["settings.tabs.usage"](), LucideGauge)] : []),
				...(signedIn ? [topic("apps", m["settings.connected_apps.title"](), LucideAppWindow)] : []),
				topic("about", m["settings.application.about"](), LucideInfo),
			],
		},
	];
}

/** The menu's `key` for an address under `/settings`, or null on the list itself. */
export const settingsTopic = (pathname: string): string | null =>
	pathname.slice(`${base}/settings`.length).split("/").filter(Boolean)[0] ?? null;
