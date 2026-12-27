<!--
	Web: the two halves of how the assistant reaches the open web: which backend searches, and how a
	URL is read. Each section keeps its own loading and saving.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import WebSearchSection from "#lib/components/admin/WebSearchSection.svelte";
	import FetchSection from "#lib/components/admin/FetchSection.svelte";
</script>

<svelte:head><title>{m["admin.web.page_title"]()}</title></svelte:head>

<div class="flex flex-col gap-8">
	<WebSearchSection />
	<FetchSection />
</div>
