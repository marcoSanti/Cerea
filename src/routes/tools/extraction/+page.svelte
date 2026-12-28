<script lang="ts">
	import ExtractionTool from "#lib/components/tools/ExtractionTool.svelte";
	import { usePublicConfig } from "#lib/utils/PublicConfig.svelte.ts";
	import { m } from "#lib/paraglide/messages.js";
	import type { PageData } from "./$types";

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();
	const publicConfig = usePublicConfig();
</script>

<svelte:head>
	<title>{m["tools.section.extraction"]()} - {publicConfig.PUBLIC_APP_NAME}</title>
</svelte:head>

<ExtractionTool status={data.tools.extraction} history={data.history} />
