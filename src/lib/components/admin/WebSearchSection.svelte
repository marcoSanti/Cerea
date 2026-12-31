<!--
	What web search runs on for the administrator's own billing group. Read only: each group's
	backend is chosen in the gateway console.

	A section of the Web screen (`/admin/web#web-search`), above fetching; the anchor is what the old
	`/admin/web-search` address redirects to.
-->
<script lang="ts">
	import { page } from "$app/state";
	import LucideExternalLink from "~icons/lucide/external-link";
	import { SECONDARY } from "#lib/components/overlay/styles.ts";
	import { m } from "#lib/paraglide/messages.js";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().webSearch;
	const hasConsole = $derived((page.data as { consoleEnabled?: boolean }).consoleEnabled === true);
</script>

<div id="web-search" class="scroll-mt-4">
	<TopicBody {setting}>
		{#snippet children(status)}
			<SettingsCard
				title={m["admin.web_search.title"]()}
				note={m["admin.web_search.description"]()}
			>
				<SettingRow
					label={status.backend
						? m["admin.web_search.group.backend"]({ backend: status.backend })
						: status.available
							? m["admin.web_search.group.available"]()
							: m["admin.web_search.group.off"]()}
					testid="web-search-group"
				>
					{#if hasConsole}
						<a href="/console/admin/search" class="{SECONDARY} self-start sm:self-auto">
							<LucideExternalLink class="size-4" />
							{m["admin.web_search.console_link"]()}
						</a>
					{/if}
				</SettingRow>
			</SettingsCard>
		{/snippet}
	</TopicBody>
</div>
