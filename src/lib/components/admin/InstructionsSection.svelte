<!--
	The deployment's instructions for every chat: one text, and whether users can read it in
	Settings. Chat only; coding agents never get it. A screen of its own
	(`/admin/assistant/instructions`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { INPUT } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";
	import { Draft, offerDraft } from "#lib/settings/draft.svelte.ts";

	const setting = adminSettings().instructions;
	const text = new Draft(() => setting.data?.instructions ?? "");
	const max = $derived(setting.data?.max ?? 4000);
	// Trimmed, like the server: trailing blanks are not saved, so not counted.
	const length = $derived(text.value.trim().length);
	const over = $derived(length > max);

	async function save() {
		const from = text.over;
		const settle = text.sending();
		const kept = await setting.save(
			{ instructions: text.value.trim() },
			{ unchanged: (now) => now.instructions === from }
		);
		settle(kept);
	}
	offerDraft(() => ({
		dirty: text.dirty,
		invalid: over,
		busy: setting.busy,
		save,
		discard: () => text.reset(),
	}));
</script>

<TopicBody {setting} intro={m["admin.instructions.description"]()} envName="ADMIN_INSTRUCTIONS">
	{#snippet children(data)}
		<SettingsCard>
			<SettingRow stacked label={m["admin.instructions.label"]()} for="admin-instructions-text">
				<textarea
					id="admin-instructions-text"
					bind:value={text.value}
					disabled={!data.configurable}
					rows="10"
					placeholder={m["admin.instructions.placeholder"]()}
					class="{INPUT} font-mono"
					aria-invalid={over}
					data-testid="instructions-text"
				></textarea>
				<p
					class="text-right text-xs {over ? 'text-danger' : 'text-ink-muted'}"
					data-testid="instructions-count"
				>
					{m["admin.instructions.count"]({ count: length, max })}
				</p>
			</SettingRow>
			<SwitchRow
				name="instructions-visible"
				label={m["admin.instructions.visible.title"]()}
				description={m["admin.instructions.visible.description"]()}
				checked={data.visible}
				disabled={!data.configurable}
				testid="instructions-visible"
				onchange={(visible) => void setting.save({ visible }, { shown: { visible } })}
			/>
		</SettingsCard>
	{/snippet}
</TopicBody>
