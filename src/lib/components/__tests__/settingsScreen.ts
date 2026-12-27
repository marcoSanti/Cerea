/** Mounts a settings topic the way it is used: inside `SettingsFrame`, unread. */
import type { Component } from "svelte";
import { page } from "vitest/browser";
import SettingsScreen from "./SettingsScreen.svelte";
import { renderWithApp, type RenderWithAppOptions } from "./renderWithApp";
import { resetAdminSettings } from "#lib/settings/adminSettings.svelte.ts";
import { resetAgentSettings } from "#lib/settings/agentSettings.svelte.ts";
import { saveNote } from "#lib/settings/saveNote.svelte.ts";

export async function renderScreen(
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any topic, whatever its props
	screen: Component<any>,
	props: Record<string, unknown> = {},
	options: RenderWithAppOptions = {}
) {
	resetAdminSettings();
	resetAgentSettings();
	saveNote.clear();
	return renderWithApp(SettingsScreen, { screen: screen as Component, props }, options);
}

/** The one Save bar, there only while typed text is not saved. */
export const saveBar = {
	bar: () => page.getByTestId("save-bar"),
	save: () => page.getByTestId("save-bar-save"),
	discard: () => page.getByTestId("save-bar-discard"),
	isShown: () => document.querySelector('[data-testid="save-bar"]') !== null,
};
export const savedNote = () => page.getByTestId("settings-saved");
