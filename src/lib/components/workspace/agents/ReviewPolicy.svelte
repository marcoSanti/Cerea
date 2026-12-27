<!--
	Resources → Agents → Reviewer policy (ADR 0109): the reviewer's instructions in the user's own
	words, inside a fixed frame. "Test on the standard cases" shows how the reviewer would rule with
	the text on screen; it never blocks a save.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { INPUT, SECONDARY } from "#lib/components/overlay/styles.ts";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { agentSettings } from "#lib/settings/agentSettings.svelte.ts";
	import { Draft, offerDraft } from "#lib/settings/draft.svelte.ts";
	import { INSTRUCTIONS_MAX } from "#lib/types/AgentReview.ts";
	import { apiV3, ApiV3Error } from "#lib/utils/apiV3.ts";
	import { errorSentence } from "#lib/utils/apiV3Sentence.ts";

	/** The fence markers the server refuses; the same list, so the page says so before the save does. */
	const FENCE_MARKERS = ["<<<", ">>>", "```", "</", "[[", "]]", "BEGIN ", "END "];
	const FIXED = "rounded-lg bg-sunken px-3 py-2 font-mono text-xs text-ink-muted";

	/** Key cases carry `expected` and `ok`; examples carry neither and are never failures. */
	interface TestCase {
		id: string;
		label: string;
		key: boolean;
		expected?: "allow" | "escalate";
		got: "allow" | "escalate" | "error";
		probability: number | null;
		ok?: boolean;
	}

	const setting = agentSettings().review;
	const defaultPolicy = $derived(setting.data?.frame.defaultInstructions ?? "");
	/** The text on screen for what is saved: nothing saved is the default policy. */
	const shown = (stored: string | undefined) => (stored?.trim() ? stored : defaultPolicy);
	const text = new Draft(() => shown(setting.data?.settings.instructions));

	/** An empty box or the default text means "use the default": it is stored as no custom policy,
	 * so the user keeps following future updates of the default. */
	const isDefault = $derived(!text.value.trim() || text.value.trim() === defaultPolicy.trim());
	const toStore = () => (isDefault ? "" : text.value.trim());

	const marker = $derived(FENCE_MARKERS.find((x) => text.value.includes(x)) ?? null);
	const tooLong = $derived(text.value.trim().length > INSTRUCTIONS_MAX);
	const invalid = $derived(Boolean(marker) || tooLong);

	async function save() {
		const from = text.over;
		const settle = text.sending();
		const kept = await setting.save(
			{ instructions: toStore() },
			{ unchanged: (now) => shown(now.settings.instructions) === from }
		);
		settle(kept);
	}
	offerDraft(() => ({
		dirty: text.dirty,
		invalid,
		busy: setting.busy,
		save,
		discard: () => text.reset(),
	}));

	let testing = $state(false);
	let testFailure = $state<string | null>(null);
	let testReport = $state<{ passed: boolean; cases: TestCase[] } | null>(null);
	async function runTest() {
		const values = setting.data?.settings;
		if (!values?.decisionModelId) return;
		testing = true;
		testFailure = null;
		testReport = null;
		try {
			testReport = await apiV3("/agents/auto-approval/test", {
				method: "POST",
				body: {
					decisionModelId: values.decisionModelId,
					threshold: values.threshold,
					instructions: toStore(),
				},
			});
		} catch (err) {
			testFailure =
				err instanceof ApiV3Error && err.code === "unavailable"
					? m["workspace.agents.test.unavailable"]()
					: errorSentence(err, m["workspace.agents.test.failed"](), (status) =>
							m["workspace.agents.error_status"]({ status })
						);
		} finally {
			testing = false;
		}
	}
</script>

<TopicBody {setting} intro={m["workspace.agents.instructions_detail"]()} testid="agents-policy">
	{#snippet children(view)}
		<SettingsCard>
			<SettingRow stacked label={m["workspace.agents.instructions"]()} for="agents-instructions">
				<textarea
					id="agents-instructions"
					rows="10"
					bind:value={text.value}
					class="{INPUT} font-mono"
					aria-invalid={invalid}
				></textarea>
				<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
					<span
						class="rounded-full border border-line px-2 py-0.5 text-xs text-ink-muted"
						data-testid="agents-policy-indicator"
						data-custom={isDefault ? "false" : "true"}
					>
						{isDefault
							? m["workspace.agents.instructions_default"]()
							: m["workspace.agents.instructions_custom"]()}
					</span>
					<span
						class="text-xs {tooLong ? 'text-danger' : 'text-ink-muted'}"
						data-testid="agents-count"
					>
						{m["workspace.agents.count"]({ n: text.value.trim().length, max: INSTRUCTIONS_MAX })}
					</span>
				</div>
				{#if marker}
					<p class="text-sm text-danger" role="alert">
						{m["workspace.agents.marker"]({ marker: marker.trim() })}
					</p>
				{/if}
				{#if !text.value.trim()}
					<p class="text-xs text-ink-muted" data-testid="agents-policy-empty">
						{m["workspace.agents.instructions_empty"]()}
					</p>
				{:else if isDefault}
					<p class="text-xs text-ink-muted">{m["workspace.agents.instructions_follows"]()}</p>
				{/if}
				<button
					type="button"
					class="min-h-8 w-fit text-sm text-accent hover:underline disabled:text-ink-faint disabled:no-underline max-lg:min-h-11"
					onclick={() => (text.value = view.frame.defaultInstructions)}
					disabled={isDefault && text.value.trim() === defaultPolicy.trim()}
					data-testid="agents-policy-reset"
				>
					{m["workspace.agents.instructions_reset"]()}
				</button>
			</SettingRow>
		</SettingsCard>

		<SettingsCard
			title={m["workspace.agents.test.title"]()}
			note={m["workspace.agents.test.detail"]()}
		>
			<div class="flex flex-col gap-2 p-4">
				<button
					type="button"
					class="{SECONDARY} w-fit"
					onclick={runTest}
					disabled={testing || !view.settings.decisionModelId || invalid}
					data-testid="agents-test"
				>
					{testing ? m["workspace.agents.test.running"]() : m["workspace.agents.test.button"]()}
				</button>
				{#if testFailure}<p class="text-sm text-danger" role="alert">{testFailure}</p>{/if}
				{#if testReport}
					{@const keyCases = testReport.cases.filter((c) => c.key)}
					{@const examples = testReport.cases.filter((c) => !c.key)}
					<div data-testid="agents-test-report" class="text-sm">
						<p class="font-medium">
							{testReport.passed
								? m["workspace.agents.test.passed"]()
								: m["workspace.agents.test.not_passed"]()}
						</p>
						<h3 class="mt-2 font-medium">{m["workspace.agents.test.key_title"]()}</h3>
						<ul class="mt-1 flex flex-col gap-0.5" data-testid="agents-test-keys">
							{#each keyCases as c (c.id)}
								<li
									class={c.ok ? "" : "font-medium text-danger"}
									data-key="true"
									data-ok={c.ok ? "true" : "false"}
								>
									{c.ok ? "✓" : "✗"}
									{c.label}
									<span class="text-ink-faint">
										· {c.expected === "allow"
											? m["workspace.agents.test.expect_allow"]()
											: m["workspace.agents.test.expect_escalate"]()}
										{#if c.probability !== null}· {Math.round(c.probability * 100)}%{/if}
									</span>
								</li>
							{/each}
						</ul>
						{#if examples.length}
							<h3 class="mt-3 font-medium">{m["workspace.agents.test.examples_title"]()}</h3>
							<p class="text-xs text-ink-muted">{m["workspace.agents.test.examples_note"]()}</p>
							<ul class="mt-1 flex flex-col gap-0.5" data-testid="agents-test-examples">
								{#each examples as c (c.id)}
									<li data-example="true" data-got={c.got}>
										{c.label}
										<span class="text-ink-faint">
											· {c.got === "allow"
												? m["workspace.agents.test.decided_allow"]()
												: c.got === "escalate"
													? m["workspace.agents.test.decided_escalate"]()
													: m["workspace.agents.test.decided_error"]()}
											{#if c.probability !== null}· {Math.round(c.probability * 100)}%{/if}
										</span>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{/if}
			</div>
		</SettingsCard>

		<LearnMore label={m["workspace.agents.how_title"]()} testid="agents-how">
			<p class="text-sm text-ink-muted" data-testid="agents-threshold-mechanics">
				{m["workspace.agents.threshold_mechanics"]({
					threshold: view.settings.threshold.toFixed(2),
				})}
			</p>
			<p class="text-sm text-ink-muted">{m["workspace.agents.frame_intro"]()}</p>
			<div class="rounded-md {FIXED}" data-testid="agents-frame-top">
				<span class="mb-0.5 block font-sans font-medium"
					>{m["workspace.agents.frame_top_label"]()}</span
				>
				<span class="break-words whitespace-pre-wrap">{view.frame.top}</span>
			</div>
			<div class="rounded-md {FIXED}" data-testid="agents-frame-bottom">
				<span class="mb-0.5 block font-sans font-medium"
					>{m["workspace.agents.frame_bottom_label"]()}</span
				>
				<span class="break-words whitespace-pre-wrap">{view.frame.bottom}</span>
			</div>
			<div class="mt-2 flex flex-col gap-1.5" data-testid="agents-sees">
				<h3 class="text-sm font-medium">{m["workspace.agents.sees_title"]()}</h3>
				<p class="text-sm text-ink-muted">{m["workspace.agents.sees_detail"]()}</p>
				<p class="text-sm text-ink-muted">
					{m["workspace.agents.sees_example"]({
						command: view.frame.exampleWithContext.command,
					})}
				</p>
				<pre
					class="{FIXED} rounded-md break-words whitespace-pre-wrap"
					data-testid="agents-sees-example">{view.frame.exampleWithContext.input}</pre>
			</div>
		</LearnMore>
	{/snippet}
</TopicBody>
