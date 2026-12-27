<!--
	Administration: every shared link in the deployment, Revoke on each, and the
	one deployment-wide switch (ADR 0120). The switch overrides the environment's
	default (ARTIFACT_SHARING_ENABLED) once it has been set.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import {
		adminRevokeShare,
		listAdminShares,
		setAdminSharing,
		type ShareLink,
	} from "#lib/utils/shareLinks.ts";
	import { NOTICE_WARN } from "#lib/components/overlay/styles.ts";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { saveNote } from "#lib/settings/saveNote.svelte.ts";
	import SharedLinksList from "./SharedLinksList.svelte";

	let links = $state<ShareLink[]>([]);
	let enabled = $state(true);
	let envDefault = $state(true);
	let onAppOrigin = $state(false);
	let loading = $state(true);
	let failure = $state(false);
	let busyId = $state<string | null>(null);
	let toggling = $state(false);

	onMount(async () => {
		try {
			const result = await listAdminShares();
			links = result.data;
			enabled = result.enabled;
			envDefault = result.envDefault;
			onAppOrigin = result.onAppOrigin;
		} catch {
			failure = true;
		} finally {
			loading = false;
		}
	});

	async function toggle(next: boolean) {
		const before = enabled;
		enabled = next;
		toggling = true;
		failure = false;
		try {
			enabled = (await setAdminSharing(next)).enabled;
			saveNote.show();
		} catch {
			enabled = before;
			failure = true;
		} finally {
			toggling = false;
		}
	}

	async function revoke(link: ShareLink) {
		busyId = link.id;
		failure = false;
		try {
			await adminRevokeShare(link.id);
			links = links.map((l) => (l.id === link.id ? { ...l, status: "revoked" as const } : l));
		} catch {
			failure = true;
		} finally {
			busyId = null;
		}
	}
</script>

<section class="flex max-w-3xl flex-col gap-6" data-testid="shared-links-admin">
	<p class="text-sm text-ink-muted">{m["share.admin.intro"]()}</p>
	<SettingsCard>
		<SwitchRow
			name="artifact-sharing"
			label={m["share.admin.toggle"]()}
			description={m["share.admin.env_default"]({
				state: envDefault ? m["share.admin.state_on"]() : m["share.admin.state_off"](),
			})}
			checked={enabled}
			disabled={loading || toggling}
			testid="sharing-toggle"
			onchange={(next) => void toggle(next)}
		/>
	</SettingsCard>
	{#if onAppOrigin}
		<p class={NOTICE_WARN}>
			{m["share.admin.app_origin_warning"]()}
		</p>
	{/if}
	{#if failure}<p class="text-sm text-danger" role="alert">
			{m["share.admin.error"]()}
		</p>{/if}

	{#if loading}
		<p class="text-sm text-ink-faint">{m["share.list.loading"]()}</p>
	{:else if links.length === 0}
		<p
			class="rounded-lg border border-line bg-surface px-3 py-6 text-center text-sm text-ink-faint"
		>
			{m["share.admin.empty"]()}
		</p>
	{:else}
		<SharedLinksList {links} showOwner {busyId} onrevoke={revoke} />
	{/if}
</section>
