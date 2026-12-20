<script lang="ts">
	import type { Token } from "#lib/utils/markedLight.ts";
	import CodeBlock from "../CodeBlock.svelte";
	import MermaidDiagram from "../MermaidDiagram.svelte";
	import { isMermaidLanguage } from "#lib/utils/mermaid/config.ts";

	interface Props {
		tokens: Token[];
		/** Whether the message these tokens belong to is currently generating. */
		loading?: boolean;
		/** Assistant-written blocks may auto-run (see CodeBlock). */
		autorun?: boolean;
		/** A document's read view: a closed mermaid fence is drawn as a diagram, not shown as code. */
		diagrams?: boolean;
	}

	let { tokens, loading = false, autorun = false, diagrams = false }: Props = $props();

	// Derive rendered tokens for memoization
	const renderedTokens = $derived(tokens);
</script>

{#each renderedTokens as token}
	{#if token.type === "text"}
		<!-- eslint-disable-next-line svelte/no-at-html-tags -->
		{@html token.html}
	{:else if token.type === "code" && diagrams && !loading && token.isClosed && isMermaidLanguage(token.lang)}
		<MermaidDiagram code={token.rawCode} />
	{:else if token.type === "code"}
		<CodeBlock
			code={token.code}
			rawCode={token.rawCode}
			loading={loading && !token.isClosed}
			messageLoading={loading}
			language={token.lang}
			{autorun}
		/>
	{/if}
{/each}
