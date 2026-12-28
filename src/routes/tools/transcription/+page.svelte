<script lang="ts">
	import TranscriptionTool from "#lib/components/tools/TranscriptionTool.svelte";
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
	<title>{m["tools.section.transcription"]()} - {publicConfig.PUBLIC_APP_NAME}</title>
</svelte:head>

<TranscriptionTool status={data.tools.transcription} history={data.history} />
