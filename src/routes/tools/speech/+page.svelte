<script lang="ts">
	import SpeechTool from "#lib/components/tools/SpeechTool.svelte";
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
	<title>{m["tools.section.speech"]()} - {publicConfig.PUBLIC_APP_NAME}</title>
</svelte:head>

<SpeechTool status={data.tools.speech} />
