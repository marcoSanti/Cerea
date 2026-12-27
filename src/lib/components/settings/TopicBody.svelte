<!--
	What every settings screen backed by the server does around its cards: the skeleton while it is
	read, the sentence when it could not be, the note when it can only be set in the environment, and
	the sentence when a choice was not kept.
-->
<script lang="ts" generics="T extends object, P extends object">
	import type { Snippet } from "svelte";
	import { onMount } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import Rich from "#lib/i18n/Rich.svelte";
	import SkeletonBusy from "#lib/components/skeleton/SkeletonBusy.svelte";
	import SkeletonFormRow from "#lib/components/skeleton/SkeletonFormRow.svelte";
	import { delayedLoading } from "#lib/utils/delayedLoading.svelte.ts";
	import { ERROR, NOTICE } from "#lib/components/overlay/styles.ts";
	import type { RemoteSetting } from "#lib/settings/remoteSetting.svelte.ts";

	interface Props {
		setting: RemoteSetting<T, P>;
		/** What the screen is about: one or two sentences. */
		intro?: string | Snippet;
		/** The variable to set instead, when the service reads its configuration from the environment. */
		envName?: string;
		testid?: string;
		children: Snippet<[T]>;
	}

	let { setting, intro, envName, testid, children }: Props = $props();

	const loading = $derived(setting.data === null && setting.loadFailure === null);
	const sk = delayedLoading(() => loading);
	const envOnly = $derived(
		(setting.data as { configurable?: boolean } | null)?.configurable === false
	);

	onMount(() => void setting.load());
</script>

{#snippet code(text: string)}<code>{text}</code>{/snippet}

<div class="flex max-w-3xl flex-col gap-6" data-testid={testid}>
	{#if intro}
		<div class="text-sm text-ink-muted">
			{#if typeof intro === "string"}<p>{intro}</p>{:else}{@render intro()}{/if}
		</div>
	{/if}
	{#if sk.visible}
		<SkeletonBusy label={m["admin.common.loading"]()}>
			<SkeletonFormRow count={3} />
		</SkeletonBusy>
	{:else if setting.data}
		{#if setting.saveFailure}
			<p class={ERROR} role="alert" data-testid="setting-failure">{setting.saveFailure}</p>
		{/if}
		{#if envOnly && envName}
			<p class={NOTICE} data-testid="setting-env-only">
				<Rich parts={m["admin.common.env_only"].parts({ name: envName })} tags={{ code }} />
			</p>
		{/if}
		{@render children(setting.data)}
	{:else if setting.loadFailure}
		<p class={ERROR} role="alert">{setting.loadFailure}</p>
	{/if}
</div>
