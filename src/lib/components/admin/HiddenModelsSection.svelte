<!--
	Models hidden from the chat picker: a switch per gateway chat model. A hidden model is not
	offered to users but stays usable for internal tasks (the title model) and in chats already on
	it (`/admin/assistant/hidden-models`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings, type HiddenModelsSetting } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().hiddenModels;
	type Row = HiddenModelsSetting["models"][number];

	const about = (row: Row) =>
		[
			row.id,
			row.reasoning ? m["admin.titles.reasoning"]() : null,
			row.is_default ? m["admin.hidden_models.default"]() : null,
			row.env_unlisted ? m["admin.hidden_models.env"]() : null,
		]
			.filter(Boolean)
			.join(" · ");

	/** One model at a time, so two administrators' switches do not undo each other. */
	const hide = (row: Row, hidden: boolean) =>
		setting.save(
			{ model: row.id, hidden },
			{
				shown: {
					models: setting.data?.models.map((r) => (r.id === row.id ? { ...r, hidden } : r)) ?? [],
				},
			}
		);
</script>

{#snippet intro()}
	<p>{m["admin.hidden_models.intro"]()}</p>
	<LearnMore>
		<p>{m["admin.hidden_models.description"]()}</p>
		<p>{m["admin.hidden_models.hint"]()}</p>
	</LearnMore>
{/snippet}

<TopicBody {setting} {intro} envName="HIDDEN_MODELS">
	{#snippet children(data)}
		{#if data.models.length === 0}
			<p class="text-sm text-ink-muted">{m["admin.hidden_models.empty"]()}</p>
		{:else}
			<SettingsCard title={m["admin.hidden_models.switch"]()}>
				{#each data.models as row (row.id)}
					<SwitchRow
						name="hide-{row.id}"
						label={row.name}
						description={about(row)}
						checked={row.env_unlisted || row.hidden}
						disabled={!data.configurable || row.is_default || row.env_unlisted}
						testid="hide-{row.id}"
						onchange={(hidden) => void hide(row, hidden)}
					/>
				{/each}
			</SettingsCard>
		{/if}
	{/snippet}
</TopicBody>
