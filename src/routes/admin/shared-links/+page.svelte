<!-- Every public artifact link of the deployment, and the switch that allows them (ADR 0120). -->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import SharedLinksAdmin from "#lib/components/sharing/SharedLinksAdmin.svelte";
</script>

<svelte:head><title>{m["share.admin.title"]()} · {m["admin.layout.title"]()}</title></svelte:head>

<SharedLinksAdmin />
