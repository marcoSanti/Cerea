<!--
	Tools: one sidebar entry with four sections, each its own address (`/tools/schedules`,
	`/tools/extraction`, `/tools/transcription`, `/tools/speech`), in the frame of Resources
	(`SettingsFrame`, ADR 0175): `/tools` is the list on a phone, and opens the first section beside
	it on a wide screen.

	Schedules leads and is left out when scheduled actions are switched off; the three standalone
	tools always show and explain themselves on their page when nothing backs them.
-->
<script lang="ts">
	import type { Snippet } from "svelte";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import SettingsFrame from "#lib/components/settings/SettingsFrame.svelte";
	import type { SettingsTopic } from "#lib/settings/menu.ts";
	import {
		availableToolsSections,
		type ToolsFlags,
		type ToolsSection,
	} from "#lib/utils/toolsSections.ts";
	import LucideCalendarClock from "~icons/lucide/calendar-clock";
	import LucideScanText from "~icons/lucide/scan-text";
	import LucideAudioLines from "~icons/lucide/audio-lines";
	import LucideVolume2 from "~icons/lucide/volume-2";

	interface Props {
		flags: ToolsFlags;
		children: Snippet;
	}

	let { flags, children }: Props = $props();

	const META = {
		schedules: { label: () => m["tools.section.schedules"](), icon: LucideCalendarClock },
		extraction: { label: () => m["tools.section.extraction"](), icon: LucideScanText },
		transcription: { label: () => m["tools.section.transcription"](), icon: LucideAudioLines },
		speech: { label: () => m["tools.section.speech"](), icon: LucideVolume2 },
	} satisfies Record<ToolsSection, { label: () => string; icon: SettingsTopic["icon"] }>;

	// `/tools?kind=agent`: the sidebar says where the user was, and Schedules opens filtered to it.
	const listKind = () =>
		page.url.pathname === `${base}/tools` ? page.url.searchParams.get("kind") : null;
	let kind = $state(listKind());
	$effect.pre(() => {
		if (page.url.pathname === `${base}/tools`) kind = listKind();
	});
	const query = $derived(kind === "chat" || kind === "agent" ? `?kind=${kind}` : "");

	const sections = $derived(availableToolsSections(flags));
	const current = $derived(
		sections.find((key) => page.url.pathname === `${base}/tools/${key}`) ?? null
	);
	const groups = $derived([
		{
			topics: sections.map((key) => ({
				key,
				href: `${base}/tools/${key}${key === "schedules" ? query : ""}`,
				label: META[key].label(),
				icon: META[key].icon,
			})),
		},
	]);
</script>

<SettingsFrame
	title={m["tools.title"]()}
	label={m["tools.sections_label"]()}
	{groups}
	{current}
	home="{base}/tools{query}"
>
	{@render children()}
</SettingsFrame>
