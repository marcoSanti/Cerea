<!--
	Models: the whole list, and what each one can be set to.

	This **is** the full list — there is no "see all" leading anywhere else.
	Splitting a searchable list of cards across a page and a settings corner
	meant two places showing the same models with different affordances.

	Two views, as everywhere else in this app's managers. The list, with a row
	per model: its name, one line, and which one is the default. And one model,
	where it can be made the default and what it may do is shown and changed.

	**"Default" is what a new chat starts on.** An open conversation keeps the
	model it was started with, so changing this does not move a chat that is
	already running — which is why the button says "Set as default" rather than
	"Use", and why the row says "Default" rather than "Active".

-->
<script lang="ts">
	import { untrack } from "svelte";
	import { useSettingsStore } from "#lib/stores/settings.ts";
	import { base } from "#lib/utils/base.ts";
	import { page } from "$app/state";
	import { BYOK_CONSOLE_PATH } from "#lib/utils/byokConsole.ts";
	import { m } from "#lib/paraglide/messages.js";
	import Rich from "#lib/i18n/Rich.svelte";
	import { goto } from "$app/navigation";
	import { modelLabel, settingsModelId } from "#lib/utils/customModelEntries.ts";
	import Switch from "#lib/components/Switch.svelte";
	import LucideCircleCheck from "~icons/lucide/circle-check";
	import LucideSearch from "~icons/lucide/search";
	import LucideExternalLink from "~icons/lucide/external-link";
	import LucideBoxes from "~icons/lucide/boxes";
	import { offerItem } from "#lib/settings/topicItem.svelte.ts";
	import ItemRow, { ROWS } from "#lib/components/settings/ItemRow.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import * as s from "#lib/components/overlay/styles.ts";

	interface ModelCard {
		id: string;
		name?: string;
		displayName?: string;
		description?: string | null;
		logoUrl?: string | null;
		preprompt?: string | null;
		unlisted?: boolean;
		multimodal?: boolean;
		supportsTools?: boolean;
		supportsReasoning?: boolean;
		supportsArtifacts?: boolean;
		/** A model on the user's own API key (gateway BYOK). */
		byok?: boolean;
		/** Set on a person's own custom model: the catalogue model it runs on. */
		customBase?: { id: string; displayName: string };
	}

	/** One switch: what it is called, what it does, and where its value lives. */
	interface Capability {
		key: "tools" | "multimodal" | "reasoning" | "artifacts" | "guidance";
		label: string;
		detail: string;
		/** What the gateway advertises for this model, and the switch's default. */
		advertised: boolean;
		/** Not a capability the model can lack: no "the model says otherwise" note beside the switch. */
		plain?: boolean;
		current: boolean;
		set: (value: boolean) => void;
	}

	interface Props {
		models: ModelCard[];
		/** Open straight onto one model's settings, from anywhere in the app. */
		initialId?: string;
	}

	let { models, initialId }: Props = $props();

	const settings = useSettingsStore();

	type View = "list" | "detail";
	// Read once: `initialId` is how the dialog was opened, not a prop that
	// changes under it.
	let view = $state<View>(untrack(() => (initialId ? "detail" : "list")));
	let current = $state<ModelCard | null>(
		untrack(() => models.find((model) => model.id === initialId) ?? null)
	);

	let filter = $state("");
	const normalise = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, " ");
	const tokens = $derived(normalise(filter).trim().split(/\s+/).filter(Boolean));

	const browsable = $derived(models.filter((model) => !model.unlisted));

	const shown = $derived(
		browsable.filter((model) => {
			// The user's own have their list below; a search finds them here too.
			if (model.customBase && tokens.length === 0) return false;
			const haystack = normalise(`${model.id} ${model.name ?? ""} ${model.displayName ?? ""}`);
			return tokens.every((token) => haystack.includes(token));
		})
	);

	/** The row's one line: whose key it uses, and what the model is. */
	const lineOf = (model: ModelCard) =>
		[
			model.byok ? m["app.model_picker.byok_badge"]() : null,
			model.description || (modelLabel(model) === model.id ? null : model.id),
		]
			.filter(Boolean)
			.join(" · ");

	function setDefault(model: ModelCard) {
		settings.instantSet({ activeModel: model.id });
	}

	function open(model: ModelCard) {
		// A custom model is edited where it is made: its prompt, base and name live
		// in the Your custom models section below, and it has no settings of its own here.
		if (model.customBase) {
			goto(`${base}/resources?tab=models&custom=${encodeURIComponent(model.id)}#custom-models`);
			return;
		}
		current = model;
		view = "detail";
	}

	function backToList() {
		view = "list";
		current = null;
	}

	offerItem(() =>
		view === "detail" && current
			? { key: "model", title: modelLabel(current), close: backToList }
			: null
	);

	// ---- one model's own settings -------------------------------------------
	//
	// Read and written straight through the settings store, per model id, the
	// same maps the per-model settings page used. Nothing is cached in local
	// state: two editors of one value that disagree is worse than a re-render.

	function setReasoning(id: string, value: boolean) {
		settings.update((current) => ({
			...current,
			reasoningOverrides: { ...current.reasoningOverrides, [id]: value },
		}));
	}
	function setArtifacts(id: string, value: boolean) {
		settings.update((current) => ({
			...current,
			artifactsOverrides: { ...current.artifactsOverrides, [id]: value },
		}));
	}
	function setTools(id: string, value: boolean) {
		settings.update((current) => ({
			...current,
			toolsOverrides: { ...current.toolsOverrides, [id]: value },
		}));
	}
	function setMultimodal(id: string, value: boolean) {
		settings.update((current) => ({
			...current,
			multimodalOverrides: { ...current.multimodalOverrides, [id]: value },
		}));
	}

	/**
	 * The four switches for one model.
	 *
	 * None is gated on the model advertising support. The advertised value is
	 * the default and the switch is the override — the same judgement the
	 * gateway makes about its own catalogue (ADR 0031): a claim rather than a
	 * contract, editable by somebody who has found out otherwise. Hiding a
	 * switch because a model does not claim a capability is how all four came
	 * to be missing.
	 */
	function capabilitiesFor(model: ModelCard): Capability[] {
		return [
			{
				key: "tools",
				label: m["models.manager.cap.tools.label"](),
				detail: m["models.manager.cap.tools.detail"](),
				advertised: Boolean(model.supportsTools),
				current: $settings.toolsOverrides?.[settingsModelId(model)] ?? Boolean(model.supportsTools),
				set: (value) => setTools(settingsModelId(model), value),
			},
			{
				key: "multimodal",
				label: m["models.manager.cap.multimodal.label"](),
				detail: m["models.manager.cap.multimodal.detail"](),
				advertised: Boolean(model.multimodal),
				current:
					$settings.multimodalOverrides?.[settingsModelId(model)] ?? Boolean(model.multimodal),
				set: (value) => setMultimodal(settingsModelId(model), value),
			},
			{
				key: "reasoning",
				label: m["models.manager.cap.reasoning.label"](),
				detail: m["models.manager.cap.reasoning.detail"](),
				advertised: Boolean(model.supportsReasoning),
				current:
					$settings.reasoningOverrides?.[settingsModelId(model)] ??
					Boolean(model.supportsReasoning),
				set: (value) => setReasoning(settingsModelId(model), value),
			},
			{
				key: "artifacts",
				label: m["models.manager.cap.artifacts.label"](),
				detail: m["models.manager.cap.artifacts.detail"](),
				// The effective default (`artifactsEnabledForTurn`, server-side):
				// an explicit flag on the model entry always wins; absent one, any
				// tool-capable model has artifacts on. `Boolean(undefined)` would
				// read "unset" as "off", which is the bug this replaces.
				advertised: model.supportsArtifacts ?? Boolean(model.supportsTools),
				current:
					$settings.artifactsOverrides?.[settingsModelId(model)] ??
					model.supportsArtifacts ??
					Boolean(model.supportsTools),
				set: (value) => setArtifacts(settingsModelId(model), value),
			},
		];
	}
</script>

{#snippet strong(text: string)}<strong>{text}</strong>{/snippet}

<!-- The workspace tab's card, where the overlay shell used to be. -->
<div class={s.EMBEDDED}>
	<div class={s.PANEL}>
		<div class={s.HEADER}>
			<p class={s.SUBTITLE}>
				{#if view === "list"}
					{m["models.manager.subtitle"]()}
				{:else}
					{current?.description || current?.id}
				{/if}
			</p>
		</div>

		{#if view === "list"}
			<div class={s.STACK}>
				{#if page.data.byokAllowed && page.data.consoleEnabled}
					<!-- Gateway BYOK: the user's own providers and models are managed in the
					     gateway console, same origin; a new tab like the other console links. -->
					<a
						href={BYOK_CONSOLE_PATH}
						target="_blank"
						rel="noopener noreferrer"
						class="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"
					>
						{m["models.manager.byok_link"]()}
						<LucideExternalLink class="size-4" />
					</a>
				{/if}
				<div class="relative">
					<LucideSearch
						class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
					/>
					<input
						type="search"
						bind:value={filter}
						placeholder={m["models.manager.search_placeholder"]()}
						aria-label={m["models.manager.search_label"]()}
						class="{s.SEARCH} pl-9"
					/>
				</div>

				{#if shown.length === 0}
					<div class={s.EMPTY}>
						<LucideBoxes class={s.EMPTY_ICON} />
						<p class={s.EMPTY_TITLE}>{m["models.manager.empty.title"]({ filter })}</p>
						<p class={s.EMPTY_DETAIL}>{m["models.manager.empty.detail"]()}</p>
						<button onclick={() => (filter = "")} class={s.PRIMARY}
							>{m["models.manager.empty.clear"]()}</button
						>
					</div>
				{:else}
					<div>
						<h3 class={s.SECTION_TITLE}>
							{m["models.manager.available_heading"]({ count: shown.length })}
						</h3>
						<ul class={ROWS}>
							{#each shown as model (model.id)}
								<ItemRow
									title={modelLabel(model)}
									detail={lineOf(model)}
									logoUrl={model.logoUrl}
									state={model.id === $settings.activeModel
										? { label: m["models.manager.pill.default"](), tone: "accent" }
										: null}
									testid="model-row"
									onclick={() => open(model)}
								/>
							{/each}
						</ul>
					</div>
				{/if}

				<LearnMore>
					<p><Rich parts={m["models.manager.tips.custom"].parts({})} tags={{ strong }} /></p>
					<p>{m["models.manager.tips.router"]()}</p>
				</LearnMore>
			</div>
		{:else if current}
			{@const model = current}
			{@const isDefault = model.id === $settings.activeModel}
			<div class={s.STACK}>
				<div class="{s.STRIP} {isDefault ? s.STRIP_ACTIVE : s.STRIP_IDLE}">
					<div class="flex items-center gap-3">
						<div class={s.STRIP_TILE} class:grayscale={!isDefault}>
							<LucideBoxes class="size-5 text-accent" />
						</div>
						<div>
							<p class={s.STRIP_HEADLINE}>
								{isDefault
									? m["models.manager.detail.is_default"]()
									: m["models.manager.detail.not_default"]()}
							</p>
							<p class={s.STRIP_DETAIL}><code>{model.id}</code></p>
							{#if model.byok}
								<p class={s.STRIP_DETAIL}>{m["app.model_picker.byok_tooltip"]()}</p>
							{/if}
						</div>
					</div>
					<div class="flex gap-2">
						{#if !isDefault}
							<button onclick={() => setDefault(model)} class={s.PRIMARY}>
								<LucideCircleCheck class="size-4" />
								{m["models.manager.card.set_default"]()}
							</button>
						{/if}
					</div>
				</div>

				<div>
					<h3 class={s.SECTION_TITLE}>{m["models.manager.detail.may_do"]()}</h3>
					<div class="flex flex-col divide-y divide-line/60">
						{#each capabilitiesFor(model) as capability (capability.key)}
							<label class="flex items-start justify-between gap-3 py-2.5 text-sm">
								<span class="min-w-0">
									{capability.label}
									<span class="block text-xs text-ink-faint">
										{capability.detail}
									</span>
									{#if !capability.plain && capability.current !== capability.advertised}
										<!-- Said out loud, because a switch disagreeing with the
										     model is the case where somebody needs to know which
										     of the two they are looking at. -->
										<span class="mt-0.5 block text-xs text-warn">
											{capability.advertised
												? m["models.manager.detail.supports"]()
												: m["models.manager.detail.not_known"]()}
										</span>
									{/if}
								</span>
								<Switch
									name="model-{capability.key}"
									bind:checked={() => capability.current, (value) => capability.set(value)}
								/>
							</label>
						{/each}
					</div>
					<p class={s.HINT}>
						{m["models.manager.detail.hint"]()}
					</p>
				</div>

				<div class={s.TIPS}>
					<h4 class={s.TIPS_TITLE}>{m["models.manager.tips.title"]()}</h4>
					<ul class={s.TIPS_LIST}>
						<li>
							<Rich parts={m["models.manager.tips.yours"].parts({})} tags={{ strong }} />
						</li>
						<li>{m["models.manager.tips.next_message"]()}</li>
					</ul>
				</div>
			</div>
		{/if}
	</div>
</div>
