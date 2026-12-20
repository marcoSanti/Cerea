<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import LucideTriangleAlert from "~icons/lucide/triangle-alert";
	import LucideRotateCw from "~icons/lucide/rotate-cw";
	import ModelEffortPicker from "./ModelEffortPicker.svelte";
	import type { ProviderRecovery, ProviderRefusal } from "#lib/utils/providerCredit.ts";

	interface Props {
		refusal: ProviderRefusal;
		recovery: ProviderRecovery;
		/** Run the failed turn again on the model as it is. */
		onretry?: () => void;
	}

	let { refusal, recovery, onretry }: Props = $props();
</script>

<!-- The provider behind a single model is out of credit (or refused the key):
     Retry alone can only fail again, so the way out is another model, picked
     with the composer's own picker. A pick switches the chat and retries. -->
<div
	role="status"
	data-exclude-from-copy
	data-testid="provider-refused"
	data-kind={refusal.kind}
	class="mt-2 w-fit max-w-full rounded-lg border border-danger/25 bg-danger-subtle px-2.5 py-1.5 text-xs text-danger"
>
	<div class="flex items-start gap-1.5">
		<LucideTriangleAlert class="mt-px size-3.5 shrink-0" />
		<span class="min-w-0 break-words">
			{#if refusal.kind === "credit"}
				{m["chat.provider_refused.credit"]({ model: recovery.modelName })}
			{:else}
				{m["chat.provider_refused.key"]({ model: recovery.modelName })}
			{/if}
		</span>
	</div>
	<div class="mt-1.5 flex flex-wrap items-center gap-1.5 pl-5">
		<span data-testid="provider-refused-choose">
			<ModelEffortPicker
				models={recovery.models}
				currentId={recovery.currentId}
				recentIds={recovery.recentIds}
				efforts={null}
				onpickModel={recovery.onpick}
				onpickEffort={() => {}}
				onmore={recovery.onmore}
				triggerClass="btn inline-flex h-7 items-center rounded-lg border bg-surface px-2 py-1 text-sm text-ink-muted shadow-xs hover:bg-hover"
			>
				{m["chat.provider_refused.choose"]()}
			</ModelEffortPicker>
		</span>
		{#if onretry}
			<button
				type="button"
				data-testid="turn-failed-retry"
				class="btn inline-flex h-7 items-center gap-1 rounded-lg border bg-surface px-2 py-1 text-sm text-ink-muted shadow-xs hover:bg-hover"
				onclick={onretry}
			>
				<LucideRotateCw class="text-xs" />
				{m["chat.turn_failed.retry"]()}
			</button>
		{/if}
	</div>
</div>
