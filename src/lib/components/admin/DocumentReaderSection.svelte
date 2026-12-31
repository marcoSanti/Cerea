<!--
	The reader for the PDFs and images of every user who has none of their own
	(`/admin/assistant/document-reader`). The value (`extractor_model`) is stored with the knowledge
	pipeline's settings and `CHAT_OCR_MODEL` fixes it; the screen works with knowledge off too.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import Rich from "#lib/i18n/Rich.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().reader;
</script>

{#snippet code(text: string)}<code class="text-xs">{text}</code>{/snippet}

<TopicBody {setting} intro={m["admin.knowledge.extractor.hint"]()}>
	{#snippet children(status)}
		{#snippet readerHint()}
			{#if status.available_extractor_models.length === 0}
				{m["admin.knowledge.extractor.none"]()}
			{:else if status.extractor_source === "env"}
				<Rich
					parts={m["admin.knowledge.extractor.env_hint"].parts({ name: "CHAT_OCR_MODEL" })}
					tags={{ code }}
				/>
			{/if}
		{/snippet}
		<SettingsCard>
			<SettingRow
				label={m["admin.knowledge.extractor.label"]()}
				for="knowledge-reader"
				description={readerHint}
			>
				{#if status.extractor_source === "env"}
					<p class="text-sm text-ink">{status.extractor_model}</p>
				{:else}
					<select
						id="knowledge-reader"
						class="{SELECT_NATIVE} sm:w-full"
						value={status.extractor_model ?? ""}
						disabled={status.available_extractor_models.length === 0}
						onchange={(event) => {
							const extractor_model = event.currentTarget.value;
							void setting.save({ extractor_model }, { shown: { extractor_model } });
						}}
						data-testid="knowledge-reader"
					>
						{#each status.available_extractor_models as candidate (candidate.id)}
							<option value={candidate.id}>
								{candidate.local
									? m["admin.knowledge.extractor.local_option"]({ id: candidate.id })
									: candidate.id}
							</option>
						{/each}
					</select>
				{/if}
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
