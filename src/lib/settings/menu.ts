/** The grouped list that Settings, Resources and Administration are navigated by. */
import type { Section } from "#lib/components/nav/SectionSwitcher.svelte";

export interface SettingsTopic {
	key: string;
	/** The screen's own address, base path included. */
	href: string;
	/** The row's text, and the title of its screen. */
	label: string;
	icon: Section["icon"];
	/** The current value, when it is short enough to be read at a glance. */
	value?: string | null;
}

export interface SettingsMenuGroup {
	label: string;
	topics: SettingsTopic[];
}
