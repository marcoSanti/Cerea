<!--
	Resources → Agents → Connectors: the ONE list of connectors the user's agents may use: their
	Cerea connectors and each paired computer's own servers. Coding sessions started from Cerea
	inherit it (and may turn items off for themselves; calls still follow Plan / Ask / Allow /
	Auto). One switch lets apps on the user's computers (goose Desktop, Claude Code in a terminal,
	any MCP client, through galopin's local endpoint, set up with `galopin goose setup`, ADR 0110)
	use the Cerea connectors too, under their own approval; it is on by default. Default list: none.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { agentSettings, type AgentConnector } from "#lib/settings/agentSettings.svelte.ts";

	const setting = agentSettings().connectors;

	const about = (option: AgentConnector) =>
		[
			option.detail,
			option.unavailable === "needs sign-in"
				? m["workspace.agents.local.needs_sign_in"]()
				: option.unavailable === "same name"
					? m["workspace.agents.local.same_name"]()
					: option.unavailable
						? m["workspace.agents.local.switched_off"]()
						: null,
			option.summary,
		]
			.filter(Boolean)
			.join(" · ");

	function toggle(option: AgentConnector, on: boolean) {
		const applied = (now: string[]) => {
			const others = now.filter((key) => key !== option.key);
			return on ? [...others, option.key] : others;
		};
		void setting.save((saved) => ({ keys: applied(saved?.selected ?? []) }), {
			shown: { selected: applied(setting.data?.selected ?? []) },
		});
	}
</script>

{#snippet intro()}
	<p>{m["workspace.agents.local.lede"]()}</p>
	<LearnMore label={m["workspace.agents.how_works"]()} testid="local-agents-how">
		<p>{m["workspace.agents.local.intro"]()}</p>
	</LearnMore>
{/snippet}

<TopicBody {setting} {intro} testid="local-agent-connectors">
	{#snippet children(data)}
		{#snippet rows(list: AgentConnector[])}
			{#each list as option (option.key)}
				{@const on = data.selected.includes(option.key)}
				<SwitchRow
					name="local-agent-{option.key}"
					label={option.name}
					description={about(option) || undefined}
					checked={on}
					disabled={option.unavailable !== undefined && !on}
					testid="local-agent-{option.key}"
					onchange={(next) => toggle(option, next)}
				/>
			{/each}
		{/snippet}
		{@const computers = data.computers.filter((computer) => computer.options.length > 0)}
		{#if data.options.length === 0 && computers.length === 0}
			<p class="text-sm text-ink-muted" data-testid="local-agents-none">
				{m["workspace.agents.local.none"]()}
			</p>
		{:else}
			{#if data.options.length > 0}
				<SettingsCard title={m["workspace.agents.local.yours"]()}>
					{@render rows(data.options)}
				</SettingsCard>
			{/if}
			{#each computers as computer (computer.computerId)}
				<SettingsCard
					title={m["workspace.agents.local.computer"]({ name: computer.name })}
					testid="local-agents-computer-{computer.computerId}"
				>
					{@render rows(computer.options)}
				</SettingsCard>
			{/each}
			<SettingsCard title={m["workspace.agents.local.apps"]()}>
				<SwitchRow
					name="local-agents-apps-too"
					label={m["workspace.agents.local.apps_too"]()}
					description={m["workspace.agents.local.apps_too_hint"]()}
					checked={data.appsToo}
					testid="local-agents-apps-too"
					onchange={(appsToo) => void setting.save({ appsToo }, { shown: { appsToo } })}
				/>
			</SettingsCard>
		{/if}
	{/snippet}
</TopicBody>
