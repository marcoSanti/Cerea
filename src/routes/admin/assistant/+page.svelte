<!--
	The Assistant was one page of stacked sections, each with an anchor, and is now a screen per
	section. An old address still finds its screen; without an anchor it is the list. Done here
	because the anchor never reaches the server.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";
	import { assistantAddress, isAssistantTopic } from "#lib/settings/adminMenu.ts";

	onMount(() => {
		const anchor = page.url.hash.slice(1);
		void goto(isAssistantTopic(anchor) ? assistantAddress(anchor) : `${base}/admin`, {
			replaceState: true,
		});
	});
</script>
