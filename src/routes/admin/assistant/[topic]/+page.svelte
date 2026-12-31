<!--
	One decision of the deployment about the assistant itself per screen: the instructions every chat
	starts from, what it may do without asking, its models, its voice. They were the stacked sections
	of one long page.
-->
<script lang="ts">
	import type { Component } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import { assistantLabel, type AssistantTopic } from "#lib/settings/adminMenu.ts";
	import InstructionsSection from "#lib/components/admin/InstructionsSection.svelte";
	import SubAgentsSection from "#lib/components/admin/SubAgentsSection.svelte";
	import CodeModeSection from "#lib/components/admin/CodeModeSection.svelte";
	import CompactionSection from "#lib/components/admin/CompactionSection.svelte";
	import BrowserSection from "#lib/components/admin/BrowserSection.svelte";
	import SlidesSection from "#lib/components/admin/SlidesSection.svelte";
	import DocumentReaderSection from "#lib/components/admin/DocumentReaderSection.svelte";
	import VoiceSection from "#lib/components/admin/VoiceSection.svelte";
	import ChatToolApprovalSection from "#lib/components/admin/ChatToolApprovalSection.svelte";
	import ImagesSection from "#lib/components/admin/ImagesSection.svelte";
	import TitleModelSection from "#lib/components/admin/TitleModelSection.svelte";
	import StartersSection from "#lib/components/admin/StartersSection.svelte";
	import HiddenModelsSection from "#lib/components/admin/HiddenModelsSection.svelte";
	import type { PageData } from "./$types";

	let { data }: { data: PageData } = $props();

	const SCREENS: Record<AssistantTopic, Component> = {
		instructions: InstructionsSection,
		"sub-agents": SubAgentsSection,
		"chat-tool-approval": ChatToolApprovalSection,
		"code-mode": CodeModeSection,
		compaction: CompactionSection,
		browser: BrowserSection,
		starters: StartersSection,
		titles: TitleModelSection,
		"hidden-models": HiddenModelsSection,
		"document-reader": DocumentReaderSection,
		voice: VoiceSection,
		images: ImagesSection,
		slides: SlidesSection,
	};
	const Screen = $derived(SCREENS[data.topic]);
</script>

<svelte:head
	><title>{assistantLabel[data.topic]()} · {m["admin.layout.title"]()}</title></svelte:head
>

<Screen />
