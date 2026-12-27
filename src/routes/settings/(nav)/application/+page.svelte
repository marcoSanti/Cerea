<!--
	The one long page this was is now several screens. An old address still finds its place: the
	tool approvals by their anchor, anything else on the list. Done here because the anchor never
	reaches the server.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";

	onMount(() => {
		const to = page.url.hash === "#tool-approvals" ? "/settings/chats#tool-approvals" : "/settings";
		void goto(`${base}${to}`, { replaceState: true });
	});
</script>
