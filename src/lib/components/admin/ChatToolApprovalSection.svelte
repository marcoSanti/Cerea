<!--
	Administration -> Assistant -> Tool approvals (ADR 0147): what the chat's second option is on this
	deployment. Users have two choices in the chat, Ask and one more; here the administrator decides
	whether that one is Allow (every call runs) or Auto (a decision model reviews each call that
	writes, and anything it is not sure of comes to the user as a card). For Auto: the model, the
	threshold and the policy text, the same reviewer the agents use, set for everyone.
-->
<script lang="ts">
	import { delayedLoading } from "#lib/utils/delayedLoading.svelte.ts";
	import SkeletonBusy from "#lib/components/skeleton/SkeletonBusy.svelte";
	import SkeletonFormRow from "#lib/components/skeleton/SkeletonFormRow.svelte";
	import { onMount } from "svelte";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";

	interface View {
		settings: {
			mode: "allow" | "auto";
			decisionModelId: string | null;
			threshold: number;
			instructions: string;
		};
		frame: { top: string; bottom: string; defaultInstructions: string };
		killSwitchOn: boolean;
		decisionModels: string[];
		catalogue: "ok" | "unreachable" | "no_gateway";
		limits: { instructionsMax: number; thresholdMin: number; thresholdMax: number };
	}

	let loading = $state(true);
	const sk = delayedLoading(() => loading);
	let loadFailure = $state<string | null>(null);
	let data = $state<View | null>(null);
	let saved = $state<View["settings"] | null>(null);

	let mode = $state<"allow" | "auto">("allow");
	let decisionModelId = $state<string | null>(null);
	let threshold = $state(0.85);
	let instructions = $state("");

	let busy = $state(false);
	let failure = $state<string | null>(null);
	let note = $state<string | null>(null);

	const dirty = $derived(
		saved !== null &&
			(mode !== saved.mode ||
				decisionModelId !== saved.decisionModelId ||
				threshold !== saved.threshold ||
				instructions !== saved.instructions)
	);

	async function problem(response: Response): Promise<string> {
		const parsed = (await response.json().catch(() => null)) as { message?: string } | null;
		return parsed?.message ?? m["admin.common.error_status"]({ status: response.status });
	}

	function apply(next: View) {
		data = next;
		saved = { ...next.settings };
		mode = next.settings.mode;
		decisionModelId = next.settings.decisionModelId;
		threshold = next.settings.threshold;
		instructions = next.settings.instructions;
	}

	async function load() {
		try {
			const response = await fetch(`${base}/api/v2/admin/chat-tool-approval`);
			if (!response.ok) throw new Error(await problem(response));
			apply(await response.json());
		} catch (err) {
			loadFailure = err instanceof Error ? err.message : m["admin.common.read_failed"]();
		} finally {
			loading = false;
		}
	}
	onMount(load);

	async function save() {
		busy = true;
		failure = null;
		note = null;
		try {
			const response = await fetch(`${base}/api/v2/admin/chat-tool-approval`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ mode, decisionModelId, threshold, instructions }),
			});
			if (!response.ok) throw new Error(await problem(response));
			apply(await response.json());
			note = m["admin.chat_tools.saved"]();
		} catch (err) {
			failure = err instanceof Error ? err.message : m["admin.common.save_failed"]();
		} finally {
			busy = false;
		}
	}

	const BTN =
		"btn rounded-lg bg-accent-solid px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-solid-hover disabled:opacity-50";
	const FIELD = "rounded-lg border border-line bg-surface px-2 py-1.5 text-sm";
</script>

<section
	id="chat-tool-approval"
	aria-labelledby="chat-tools-title"
	class="flex flex-col gap-4"
	data-testid="chat-tool-approval"
>
	<div>
		<h2 id="chat-tools-title" class="text-lg font-semibold">{m["admin.chat_tools.title"]()}</h2>
		<p class="mt-1 text-sm text-ink-muted">{m["admin.chat_tools.intro"]()}</p>
		<a
			href="{base}/admin/agents/review-log"
			class="mt-1 inline-block text-sm underline"
			data-testid="chat-tools-log-link">{m["admin.auto.log.link"]()}</a
		>
	</div>

	{#if sk.visible}
		<SkeletonBusy label={m["admin.common.loading"]()}>
			<SkeletonFormRow count={3} />
		</SkeletonBusy>
	{:else if loading}
		<!-- inside the delay: nothing yet -->
	{:else if loadFailure}
		<p class="text-sm text-danger" role="alert">{loadFailure}</p>
	{:else if data}
		<fieldset class="flex flex-col gap-2">
			<legend class="text-sm font-medium">{m["admin.chat_tools.second_option"]()}</legend>
			<label class="flex items-start gap-2 text-sm">
				<input
					type="radio"
					bind:group={mode}
					value="allow"
					class="mt-0.5"
					data-testid="chat-tools-allow"
				/>
				<span>
					<span class="font-medium">{m["admin.chat_tools.allow"]()}</span>
					<span class="block text-ink-muted">{m["admin.chat_tools.allow_detail"]()}</span>
				</span>
			</label>
			<label class="flex items-start gap-2 text-sm">
				<input
					type="radio"
					bind:group={mode}
					value="auto"
					class="mt-0.5"
					data-testid="chat-tools-auto"
				/>
				<span>
					<span class="font-medium">{m["admin.chat_tools.auto"]()}</span>
					<span class="block text-ink-muted">{m["admin.chat_tools.auto_detail"]()}</span>
				</span>
			</label>
		</fieldset>

		{#if mode === "auto"}
			{#if data.killSwitchOn}
				<p
					class="rounded-md border border-line bg-sunken px-3 py-2 text-sm"
					data-testid="chat-tools-killswitch"
				>
					{m["admin.auto.killswitch"]()}
				</p>
			{/if}

			<label class="flex flex-col gap-1 text-sm">
				<span class="font-medium">{m["admin.chat_tools.model"]()}</span>
				<select bind:value={decisionModelId} class={FIELD} data-testid="chat-tools-model">
					<option value={null}>{m["admin.chat_tools.model_none"]()}</option>
					{#each data.decisionModels as id (id)}
						<option value={id}>{id}</option>
					{/each}
					{#if decisionModelId && !data.decisionModels.includes(decisionModelId)}
						<option value={decisionModelId}>{decisionModelId}</option>
					{/if}
				</select>
				{#if data.catalogue === "unreachable"}
					<span class="text-ink-muted">{m["admin.chat_tools.catalogue_unreachable"]()}</span>
				{:else if data.catalogue === "no_gateway"}
					<span class="text-ink-muted">{m["admin.chat_tools.catalogue_no_gateway"]()}</span>
				{:else if data.decisionModels.length === 0}
					<span class="text-ink-muted">{m["admin.chat_tools.catalogue_none"]()}</span>
				{/if}
			</label>

			<label class="flex flex-col gap-1 text-sm">
				<span class="font-medium">{m["admin.chat_tools.threshold"]()}</span>
				<input
					type="number"
					step="0.01"
					min={data.limits.thresholdMin}
					max={data.limits.thresholdMax}
					bind:value={threshold}
					class="{FIELD} w-28"
					data-testid="chat-tools-threshold"
				/>
				<span class="text-ink-muted">{m["admin.chat_tools.threshold_detail"]()}</span>
			</label>

			<div class="flex flex-col gap-1 text-sm">
				<label for="chat-tools-instructions" class="font-medium"
					>{m["admin.chat_tools.instructions"]()}</label
				>
				<p class="rounded-md bg-sunken px-3 py-2 text-ink-muted" data-testid="chat-tools-frame-top">
					{data.frame.top}
				</p>
				<textarea
					id="chat-tools-instructions"
					bind:value={instructions}
					rows="7"
					maxlength={data.limits.instructionsMax}
					class={FIELD}
					data-testid="chat-tools-instructions"
				></textarea>
				<p class="rounded-md bg-sunken px-3 py-2 text-ink-muted">{data.frame.bottom}</p>
				<div>
					<button
						type="button"
						class="text-sm underline"
						onclick={() => (instructions = data?.frame.defaultInstructions ?? "")}
						data-testid="chat-tools-reset"
					>
						{m["admin.chat_tools.reset"]()}
					</button>
				</div>
			</div>
		{/if}

		<div class="flex flex-col gap-2">
			<div>
				<button
					type="button"
					class={BTN}
					onclick={save}
					disabled={busy || !dirty}
					data-testid="chat-tools-save"
				>
					{busy ? m["admin.common.saving"]() : m["admin.common.save"]()}
				</button>
			</div>
			{#if failure}<p class="text-sm text-danger" role="alert">{failure}</p>{/if}
			{#if note}<p class="text-sm text-ok" role="status">{note}</p>{/if}
		</div>
	{/if}
</section>
