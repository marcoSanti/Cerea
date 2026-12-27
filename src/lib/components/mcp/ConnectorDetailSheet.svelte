<!--
	One connector in full, in a sheet: its complete name and description, the computer it runs on,
	and `ConnectorDetails`.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import Modal from "#lib/components/Modal.svelte";
	import ConnectorDetails from "./ConnectorDetails.svelte";
	import { localConnectorText } from "#lib/localConnectorText.ts";
	import type { McpConnectorView } from "#lib/types/McpConnector.ts";
	import LucideX from "~icons/lucide/x";

	interface Props {
		connector: McpConnectorView;
		onclose: () => void;
	}

	let { connector, onclose }: Props = $props();

	const local = $derived(connector.local);
	const text = $derived(local ? localConnectorText(local) : undefined);
	const title = $derived(text ? text.name : connector.name);
	const description = $derived(text?.description);
	const titleId = `connector-detail-${Math.random().toString(36).slice(2, 8)}`;
</script>

<Modal sheet width="sm:w-[28rem]" labelledBy={titleId} {onclose}>
	<div class="p-5 pb-6" data-testid="connector-detail">
		<div class="mb-4 flex items-start justify-between gap-3">
			<div class="min-w-0">
				<h2 id={titleId} class="text-lg font-semibold break-words text-ink">
					{title}
				</h2>
				{#if local}
					<p class="text-sm text-ink-faint">
						{m["mcp.detail.on_machine"]({ machine: local.machineName })}
					</p>
				{/if}
			</div>
			<button
				type="button"
				aria-label={m["app.close"]()}
				onclick={onclose}
				class="-m-1 shrink-0 rounded-lg p-1 text-ink-faint hover:bg-hover"
			>
				<LucideX class="size-5" />
			</button>
		</div>

		{#if description}
			<p class="mb-4 text-sm break-words text-ink-muted">{description}</p>
		{/if}

		<ConnectorDetails {connector} />
	</div>
</Modal>
