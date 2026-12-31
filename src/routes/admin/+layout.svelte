<!--
	The chat's administration area.

	Separate from the Pystino console on purpose, and the split is by *whose
	decision it is* rather than by which service stores the data (ADR 0062). The
	console owns providers, models, prices, quotas, redaction and users — how the
	platform is run. This owns what the product does: which model reads a
	document, what fetches a URL, which connectors everybody gets, what is
	published to everyone. Several of those are gateway rows underneath; the
	decision is still a product one, and this is where it is made.

	Who may be here is the gateway's answer (`GET /v1/me`), never the chat's own
	`user.isAdmin`, which comes from a HuggingFace organisation claim and means
	nothing in this deployment.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { page } from "$app/state";
	import { m } from "#lib/paraglide/messages.js";
	import { base } from "#lib/utils/base.ts";
	import LucideExternalLink from "~icons/lucide/external-link";
	import SettingsFrame from "#lib/components/settings/SettingsFrame.svelte";
	import { adminMenu, adminTopic, loadAdminMenu } from "#lib/settings/adminMenu.ts";
	import { SECONDARY } from "#lib/components/overlay/styles.ts";
	import type { LayoutServerData } from "./$types";

	let { data, children }: { data: LayoutServerData; children: import("svelte").Snippet } = $props();

	const knowledge = $derived(
		(page.data as { knowledgeEnabled?: boolean }).knowledgeEnabled !== false
	);
	const groups = $derived(adminMenu({ knowledge }));

	onMount(() => {
		if (data.identity?.isAdmin) loadAdminMenu({ knowledge });
	});
</script>

<!--
	`!isAdmin`, not `!identity`. The first version tested only whether the
	gateway answered at all, so a signed-in non-administrator was handed the
	whole panel and every button in it then 403'd — which is exactly the
	experience asking the gateway was supposed to prevent. Found by
	`scripts/test_admin_panel_live.py`, not by a unit test: the refusal depends
	on a real answer from a real gateway.
-->
{#if !data.identity?.isAdmin}
	<div class="mx-auto flex max-w-2xl flex-col gap-4 p-6">
		<h1 class="text-lg font-semibold">{m["admin.layout.title"]()}</h1>
		{#if !data.signedIn}
			<p class="text-sm text-ink-muted">{m["admin.layout.not_signed_in"]()}</p>
		{:else if data.identity}
			<!-- The gateway answered and said no. Said plainly, because this is
			     the common case and it is not an error. -->
			<div class="rounded-lg border border-line bg-sunken p-4 text-sm">
				<p class="font-medium">{m["admin.layout.denied.title"]()}</p>
				<p class="mt-1 text-ink-muted">
					{m["admin.layout.denied.body"]({
						who: data.identity.email ?? m["admin.layout.denied.yourself"](),
					})}
				</p>
			</div>
		{:else}
			<!-- Two different problems, said apart. A bare 403 would send somebody
			     to ask for a permission they may already have. -->
			<div class="rounded-lg border border-warn/20 bg-warn-subtle p-4 text-sm text-warn">
				<p class="font-medium">{m["admin.layout.needs_admin.title"]()}</p>
				<p class="mt-1">
					{m["admin.layout.needs_admin.body"]()}
				</p>
			</div>
		{/if}
	</div>
{:else}
	<SettingsFrame
		title={m["admin.layout.title"]()}
		label={m["admin.layout.sections_label"]()}
		{groups}
		current={adminTopic(page.url.pathname)}
		home="{base}/admin"
	>
		{#snippet actions()}
			{#if (page.data as { consoleEnabled?: boolean }).consoleEnabled}
				<!-- Not a section of this panel but a way out of it: the platform side (providers,
				     models, prices, quotas, users) lives in the Pystino console, same origin. A
				     small outlined button, unlike the rows below so nobody expects a screen to open
				     beside it. The short label keeps the title row to one line; the full sentence is
				     its tooltip and accessible name. Gated on CHAT_CONSOLE_ENABLED: a standalone
				     profile's origin does not serve /console. -->
				<a
					href="/console"
					title={m["admin.layout.console_link"]()}
					aria-label={m["admin.layout.console_link"]()}
					class="{SECONDARY} shrink-0"
				>
					<LucideExternalLink class="size-4" />
					{m["admin.layout.console"]()}
				</a>
			{/if}
		{/snippet}
		{@render children()}
	</SettingsFrame>
{/if}
