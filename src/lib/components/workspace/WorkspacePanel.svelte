<!--
	Resources (once "Workspace"): what the user's chats and coding agents work with, one screen per
	subject, navigated by the list of `SettingsFrame` (ADR 0175). Custom models are a section of
	Models ("Your custom models") and Local connectors a section of Connectors ("On your machines");
	`?tab=custom` and `?tab=local` redirect to them (`workspaceRedirect`).

	**The screen and the item are the address.** `?tab=models|mcp|kb|skills|memory` picks the
	screen, `?tab=agents&topic=…` one of the agents' (`resourcesMenu.ts`), and an `?id=` opens one
	item's own view, so old `/knowledge/…` links redirect to `?tab=kb&id=…`. `id` is read once by
	the manager it belongs to (`initialId`, see each manager), so the contents are keyed on screen +
	`id`: a new address remounts.
-->
<script lang="ts">
	import { onMount, type Component } from "svelte";
	import { goto } from "$app/navigation";
	import { m } from "#lib/paraglide/messages.js";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";
	import type { LayoutData } from "../../../routes/$types";

	import ModelsManager from "#lib/components/models/ModelsManager.svelte";
	import CustomModelsManager from "#lib/components/models/CustomModelsManager.svelte";
	import MCPServerManager from "#lib/components/mcp/MCPServerManager.svelte";
	import KnowledgeManager from "#lib/components/knowledge/KnowledgeManager.svelte";
	import SkillsManager from "#lib/components/skills/SkillsManager.svelte";
	import MemoryManager from "#lib/components/memory/MemoryManager.svelte";
	import LocalConnectors from "#lib/components/workspace/LocalConnectors.svelte";
	import NewSessions from "#lib/components/workspace/agents/NewSessions.svelte";
	import AutoRules from "#lib/components/workspace/agents/AutoRules.svelte";
	import Reviewer from "#lib/components/workspace/agents/Reviewer.svelte";
	import ReviewPolicy from "#lib/components/workspace/agents/ReviewPolicy.svelte";
	import RelayedCoordination from "#lib/components/workspace/RelayedCoordination.svelte";
	import LocalAgentConnectors from "#lib/components/workspace/LocalAgentConnectors.svelte";
	import {
		agentAnchorAddress,
		loadResourcesMenu,
		resourceKey,
		resourceScreen,
		resourcesMenu,
		type AgentTopic,
	} from "#lib/settings/resourcesMenu.ts";
	import { topicItem } from "#lib/settings/topicItem.svelte.ts";
	import { useSettingsStore } from "#lib/stores/settings.ts";
	import { CUSTOM_MODELS_ID, ON_YOUR_MACHINES_ID } from "#lib/utils/workspaceTabs.ts";
	import { scrollWithin } from "#lib/utils/scrollWithin.ts";
	import SettingsFrame from "#lib/components/settings/SettingsFrame.svelte";

	interface Props {
		data: LayoutData;
	}

	let { data }: Props = $props();

	const settings = useSettingsStore();

	// What this deployment has. Memory and Knowledge hide on the same terms: with
	// `CHAT_MEMORY_ENABLED=false` or no Postgres their routes answer 404, so the screen would only
	// ever show an error. The agents' settings are the signed-in user's, where coding agents exist
	// (ADR 0109).
	const available = $derived({
		knowledge: data.knowledgeEnabled !== false,
		memory: data.memoryEnabled !== false,
		agents: Boolean(data.user) && data.codeAgentsEnabled === true,
	});
	const screen = $derived(resourceScreen(page.url, available));
	const current = $derived(resourceKey(screen));
	const otherComputers = $derived(
		$settings.relayedCoordinationEnabled !== false &&
			(page.data as { codeRelayedCoordinationEnabled?: boolean }).codeRelayedCoordinationEnabled !==
				false
	);
	const groups = $derived(resourcesMenu(available, otherComputers));
	onMount(() => loadResourcesMenu(available));

	const tab = $derived(screen.kind === "tab" ? screen.tab : null);

	const AGENT_SCREENS: Record<AgentTopic, Component> = {
		sessions: NewSessions,
		rules: AutoRules,
		reviewer: Reviewer,
		policy: ReviewPolicy,
		computers: RelayedCoordination,
		connectors: LocalAgentConnectors,
	};

	$effect(() => {
		const moved = agentAnchorAddress(page.url);
		if (moved) void goto(moved, { replaceState: true });
	});

	const initialId = $derived(page.url.searchParams.get("id") ?? undefined);
	// MCP servers are a flat list with no per-item view, so an `id` beside
	// `?tab=mcp` has nothing to open and is ignored.
	const initialItemId = $derived(tab === "mcp" ? undefined : initialId);
	// A custom model's own view, in its section of the Models tab (`?tab=models&custom=<id>`).
	const customId = $derived(
		tab === "models" ? (page.url.searchParams.get("custom") ?? undefined) : undefined
	);

	// A section address (`#on-your-machines`, `#custom-models`) scrolls the page's own
	// column, never the window, once the tab has drawn its sections.
	$effect(() => {
		void tab;
		void customId;
		const hash = page.url.hash.slice(1);
		if (!hash) return;
		const timer = setTimeout(() => {
			const el = document.getElementById(hash);
			if (el) scrollWithin(el, { offset: 8 });
		}, 0);
		return () => clearTimeout(timer);
	});
</script>

<SettingsFrame
	title={m["workspace.title"]()}
	label={m["workspace.sections_label"]()}
	{groups}
	{current}
	home="{base}/resources"
>
	{#key `${current}:${initialItemId ?? ""}:${customId ?? ""}`}
		{#if tab === "models"}
			<!-- An open item has the screen to itself. -->
			<div hidden={topicItem.current?.key === "custom-model"}>
				<ModelsManager models={data.models} initialId={initialItemId} />
			</div>
			<!-- Custom models: the user's own models, a section of this tab. -->
			<section
				id={CUSTOM_MODELS_ID}
				class="scroll-mt-2 {topicItem.current ? '' : 'mt-8'}"
				hidden={topicItem.current?.key === "model"}
				data-testid="custom-models-section"
			>
				<CustomModelsManager
					models={data.models}
					customModels={data.customModels ?? []}
					initialId={customId}
				/>
			</section>
		{:else if tab === "mcp"}
			<!-- An open connector has the screen to itself. -->
			<div hidden={topicItem.current?.key === "local-connector"}>
				<MCPServerManager />
			</div>
			<!-- Connectors on the user's own machines, offered over the machine link
				     (LOCAL_CONNECTORS_ENABLED: off, the endpoints answer 404 and the section is not drawn). -->
			{#if data.localConnectorsEnabled === true}
				<section
					id={ON_YOUR_MACHINES_ID}
					class="scroll-mt-2 {topicItem.current ? '' : 'mt-8'}"
					hidden={topicItem.current?.key === "connector"}
					data-testid="on-your-machines"
				>
					<LocalConnectors />
				</section>
			{/if}
		{:else if screen.kind === "agents"}
			{@const Screen = AGENT_SCREENS[screen.topic]}
			<Screen />
		{:else if tab === "kb"}
			<KnowledgeManager initialId={initialItemId} />
		{:else if tab === "memory"}
			<MemoryManager />
		{:else if tab === "skills"}
			<SkillsManager initialId={initialItemId} />
		{/if}
	{/key}
</SettingsFrame>
