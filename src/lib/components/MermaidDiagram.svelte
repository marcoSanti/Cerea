<script lang="ts">
	import { onMount } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import { isDark, renderDiagram, type DiagramResult } from "#lib/utils/mermaid/render.ts";

	/**
	 * A Mermaid fence of a Markdown document, drawn (read view). The same Mermaid setup as everywhere
	 * (`utils/mermaid/config.ts`: strict, no click callbacks, no HTML labels), in the page's light or dark
	 * theme. A diagram that does not parse is shown as its source with a short reason, never as a blank.
	 */
	interface Props {
		code: string;
	}
	let { code }: Props = $props();

	let dark = $state(isDark());
	let result = $state<DiagramResult | undefined>();
	let runs = 0;

	onMount(() => {
		const root = document.documentElement;
		const watch = new MutationObserver(() => (dark = isDark()));
		watch.observe(root, { attributes: true, attributeFilter: ["class"] });
		return () => watch.disconnect();
	});

	$effect(() => {
		const source = code;
		const theme = dark;
		const mine = ++runs;
		void renderDiagram(source, theme).then((made) => {
			if (mine === runs) result = made;
		});
	});
</script>

<figure
	class="mermaid-diagram my-4"
	data-testid="mermaid-diagram"
	data-state={result ? (result.ok ? "ready" : "error") : "drawing"}
>
	{#if !result}
		<p class="text-xs text-ink-faint" role="status">{m["chat.panel.diagram.drawing"]()}</p>
	{:else if result.ok}
		<div
			class="flex justify-center overflow-x-auto [&>svg]:h-auto [&>svg]:max-w-full"
			role="img"
			aria-label={m["chat.panel.diagram.label"]()}
		>
			<!-- eslint-disable-next-line svelte/no-at-html-tags -->
			{@html result.svg}
		</div>
	{:else}
		<p class="mb-1 text-xs text-danger" role="alert" data-testid="mermaid-diagram-error">
			{result.error
				? m["chat.panel.diagram.error"]({ reason: result.error })
				: m["chat.panel.diagram.error_generic"]()}
		</p>
		<pre
			class="overflow-x-auto rounded-md border border-line bg-sunken p-3 text-xs text-ink"
			aria-label={m["chat.panel.diagram.source"]()}><code>{code}</code></pre>
	{/if}
</figure>
