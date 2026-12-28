/** The list that Settings, Resources, Administration and Tools are navigated by. */
import type { Component, ComponentType, SvelteComponent } from "svelte";

export interface SettingsTopic {
	key: string;
	/** The screen's own address, base path included. */
	href: string;
	/** The row's text, and the title of its screen. */
	label: string;
	/** An icon component taking `class`: the unplugin icons are class components, ours are runes. */
	icon: Component<{ class?: string }> | ComponentType<SvelteComponent<{ class?: string }>>;
	/** The current value, when it is short enough to be read at a glance. */
	value?: string | null;
}

export interface SettingsMenuGroup {
	/** None when the list is short enough to be one group. */
	label?: string;
	topics: SettingsTopic[];
}
