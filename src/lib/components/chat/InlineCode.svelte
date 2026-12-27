<!--
	Plain text a model wrote, with its `code` drawn as code. Only that: no other Markdown, and the
	text is always text, never HTML. A backtick with no partner stays as it is.
-->
<script lang="ts">
	let { text }: { text: string } = $props();
	/** Odd entries are the code: `split` keeps what the group matched. */
	let parts = $derived(text.split(/`([^`\n]+)`/));
</script>

{#each parts as part, i (i)}{#if i % 2 === 1}<code
			class="rounded-sm bg-sunken px-1 py-px font-mono break-words">{part}</code
		>{:else}{part}{/if}{/each}
