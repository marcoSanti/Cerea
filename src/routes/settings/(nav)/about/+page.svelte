<!-- Settings → About this server: version, commit and gateway address, for support and bug reports. -->
<script lang="ts">
	import { onMount } from "svelte";
	import { page } from "$app/state";
	import { APP_VERSION } from "#lib/utils/appVersion.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { usePublicConfig } from "#lib/utils/PublicConfig.svelte.ts";
	import { useAPIClient, handleResponse } from "#lib/APIClient.ts";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";

	const publicConfig = usePublicConfig();
	const client = useAPIClient();

	// The product's own name is not a word to translate. i18n: literal
	const PRODUCT_NAME = "Cerea";
	const CEREA_REPO = "https://github.com/paoloviviani/Cerea";
	// The image sets the full commit; a dev build may have "unknown" or nothing.
	const commitSha = $derived(
		/^[0-9a-f]{7,40}$/.test(publicConfig.PUBLIC_COMMIT_SHA ?? "")
			? publicConfig.PUBLIC_COMMIT_SHA
			: ""
	);

	let OPENAI_BASE_URL = $state<string | null>(null);
	onMount(async () => {
		try {
			const cfg = await client.debug.config.get().then(handleResponse);
			OPENAI_BASE_URL = (cfg as { OPENAI_BASE_URL?: string }).OPENAI_BASE_URL || null;
		} catch {
			// The debug endpoint is not everywhere; the line stays out.
		}
	});
</script>

<svelte:head
	><title>{m["settings.application.about"]()} · {m["settings.title"]()}</title></svelte:head
>

<div class="max-w-3xl">
	<SettingsCard testid="about-server">
		<div class="flex flex-col gap-2 p-4 text-sm text-ink-muted">
			<p data-testid="app-version">
				<a
					href={`${CEREA_REPO}/releases/tag/v${APP_VERSION}`}
					target="_blank"
					rel="noreferrer"
					class="hover:underline">{PRODUCT_NAME} {APP_VERSION}</a
				>{#if commitSha}<span aria-hidden="true">{"\u00a0·\u00a0"}</span><a
						href={`${CEREA_REPO}/commit/${commitSha}`}
						target="_blank"
						rel="noreferrer"
						class="font-mono hover:underline">{commitSha.slice(0, 7)}</a
					>{/if}
			</p>
			{#if OPENAI_BASE_URL !== null}
				<p>
					<span class="font-medium">{m["settings.application.api_base_url"]()}</span>
					<code class="ml-1 font-mono text-xs break-all text-ink">{OPENAI_BASE_URL}</code>
				</p>
			{/if}
			{#if page.data.isAdmin}
				<p>
					<span
						class="inline-block rounded-md bg-sunken px-2 py-0.5 text-xs font-medium text-ink-muted"
					>
						{m["settings.application.admin_mode"]()}
					</span>
				</p>
			{/if}
		</div>
	</SettingsCard>
</div>
