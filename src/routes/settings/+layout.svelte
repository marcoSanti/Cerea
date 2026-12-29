<!--
	The user's settings, in the same frame as Resources and Administration (ADR 0175): the list and
	the screens are in `settingsMenu.ts`.
-->
<script lang="ts">
	import { onMount, type Snippet } from "svelte";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import SettingsFrame from "#lib/components/settings/SettingsFrame.svelte";
	import { settingsMenu, settingsTopic } from "#lib/settings/settingsMenu.ts";
	import { subscribeToTheme, type ThemePreference } from "#lib/switchTheme.ts";

	let { children }: { children?: Snippet } = $props();

	let theme = $state<ThemePreference | null>(null);
	onMount(() => subscribeToTheme((now) => (theme = now.preference)));

	const groups = $derived(
		settingsMenu({
			signedIn: Boolean(page.data.user),
			agents: page.data.codeAgentsEnabled === true,
			usage: Boolean(page.data.usageEnabled),
			theme,
		})
	);
</script>

<SettingsFrame
	title={m["settings.title"]()}
	label={m["settings.sections_label"]()}
	{groups}
	current={settingsTopic(page.url.pathname)}
	home="{base}/settings"
>
	{@render children?.()}
</SettingsFrame>
