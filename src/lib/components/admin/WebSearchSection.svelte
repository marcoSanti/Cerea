<!--
	Which search backend web search runs on. The sibling of the document-reader choice on the
	Knowledge screen, and the same shape: the gateway offers the backends, an administrator picks
	one, an env value (`WEB_SEARCH_MODEL`) overrides it.

	A section of the Web screen (`/admin/web#web-search`), above fetching; the anchor is what the old
	`/admin/web-search` address redirects to.
-->
<script lang="ts">
	import { SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import { m } from "#lib/paraglide/messages.js";
	import Rich from "#lib/i18n/Rich.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().webSearch;
</script>

{#snippet code(text: string)}<code>{text}</code>{/snippet}

<div id="web-search" class="scroll-mt-4">
	<TopicBody {setting}>
		{#snippet children(status)}
			{@const none = status.available_backends.length === 0}
			{#snippet hint()}
				{#if none}
					{m["admin.web_search.hint.none"]()}
				{:else if status.source === "env"}
					<Rich
						parts={m["admin.web_search.hint.env"].parts({ name: "WEB_SEARCH_MODEL" })}
						tags={{ code }}
					/>
				{:else if status.stale}
					{m["admin.web_search.hint.stale"]({ backend: status.stored_backend ?? "" })}
				{:else if !status.stored_backend}
					{m["admin.web_search.hint.unchosen"]()}
				{:else}
					{m["admin.web_search.hint.shared"]()}
				{/if}
			{/snippet}
			<SettingsCard
				title={m["admin.web_search.title"]()}
				note={m["admin.web_search.description"]()}
			>
				<SettingRow
					label={m["admin.web_search.backend.label"]()}
					for="web-search-backend"
					description={hint}
				>
					{#if status.source === "env"}
						<p class="text-sm text-ink" data-testid="web-search-env">
							{status.backend ?? m["admin.web_search.backend.not_offered"]()}
						</p>
					{:else}
						<select
							id="web-search-backend"
							class="{SELECT_NATIVE} sm:w-full"
							value={status.stored_backend ?? ""}
							disabled={none}
							onchange={(event) => {
								const backend = event.currentTarget.value || null;
								void setting.save(
									{ backend },
									{ shown: { stored_backend: backend, stale: false } }
								);
							}}
							data-testid="web-search-backend"
						>
							<option value="">{m["admin.web_search.backend.policy_option"]()}</option>
							{#each status.available_backends as backend (backend)}
								<option value={backend}>{backend}</option>
							{/each}
							{#if status.stored_backend && !status.available_backends.includes(status.stored_backend)}
								<option value={status.stored_backend}>{status.stored_backend}</option>
							{/if}
						</select>
					{/if}
				</SettingRow>
			</SettingsCard>
		{/snippet}
	</TopicBody>
</div>
