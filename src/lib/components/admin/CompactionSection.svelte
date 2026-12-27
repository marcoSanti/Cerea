<!--
	When a long chat is summarised for the model (compaction, ADR 0171): the share of the model's
	context window at which it happens (`/admin/assistant/compaction`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { INPUT } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";

	const setting = adminSettings().compaction;
	const percent = new Draft<number | null>(() => setting.data?.percent ?? null);
	const min = $derived(setting.data?.min ?? 30);
	const max = $derived(setting.data?.max ?? 90);
	const valid = $derived(
		Number.isInteger(percent.value) && Number(percent.value) >= min && Number(percent.value) <= max
	);

	async function save() {
		const from = percent.over;
		const kept = await setting.save(
			{ percent: Number(percent.value) },
			{ unchanged: (now) => now.percent === from }
		);
		if (kept) percent.reset();
		else percent.rebase();
	}
	offerDraft(() => ({
		dirty: percent.dirty,
		invalid: !valid,
		busy: setting.busy,
		save,
		discard: () => percent.reset(),
	}));
</script>

<TopicBody {setting} intro={m["admin.compaction.description"]()} envName="CHAT_COMPACTION_PERCENT">
	{#snippet children(data)}
		<SettingsCard>
			<SettingRow
				label={m["admin.compaction.label"]()}
				for="compaction-percent"
				description={m["admin.compaction.range"]({ min, max })}
			>
				<span class="flex items-center gap-2">
					<input
						id="compaction-percent"
						type="number"
						inputmode="numeric"
						{min}
						{max}
						step="1"
						bind:value={percent.value}
						onkeydown={saveOnEnter}
						disabled={!data.configurable}
						aria-invalid={!valid}
						class="{INPUT} !w-24"
						data-testid="compaction-percent"
					/>
					<span class="text-sm text-ink-muted">%</span>
				</span>
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
