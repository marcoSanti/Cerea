<!-- Settings → Connected apps: only where there is a sign-in, since apps sign in as a user. -->
<script lang="ts">
	import { page } from "$app/state";
	import { m } from "#lib/paraglide/messages.js";
	import ConnectedApps from "#lib/components/settings/ConnectedApps.svelte";
</script>

<svelte:head
	><title>{m["settings.connected_apps.title"]()} · {m["settings.title"]()}</title></svelte:head
>

{#if page.data.user}<ConnectedApps />{/if}
