<!--
	Resources → Agents → What Auto may do (ADR 0109): on Auto, each kind of action either runs, is
	judged by the reviewer, or comes to the user. Each choice saves at once, and only its own row is
	sent.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { NOTICE_WARN } from "#lib/components/overlay/styles.ts";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import ReviewNotice from "#lib/components/workspace/agents/ReviewNotice.svelte";
	import SecretRulesInfo from "#lib/components/workspace/agents/SecretRulesInfo.svelte";
	import {
		agentSettings,
		changeReview,
		noDecisionModel,
	} from "#lib/settings/agentSettings.svelte.ts";
	import { PERMISSION_CLASSES, type PermissionClass } from "#lib/types/machineProtocolConstants.ts";
	import {
		PER_CLASS_DEFAULTS,
		SECRET_RULES_CLASS,
		type ReviewAnswerer,
	} from "#lib/types/AgentReview.ts";
	import { className } from "#lib/utils/autoApproval.ts";

	const setting = agentSettings().review;

	const ANSWERS: ReviewAnswerer[] = ["run", "reviewer", "you"];
	const answerLabel = (who: ReviewAnswerer) =>
		who === "run"
			? m["workspace.agents.row.run"]()
			: who === "reviewer"
				? m["workspace.agents.row.reviewer"]()
				: who === "rules"
					? m["workspace.agents.row.rules"]()
					: m["workspace.agents.row.you"]();
	/** Credential paths always raise a card, so "runs" is not offered for secrets. Secret rules is
	 * the outside-access row's fourth value (between Runs and Reviewer, the cautious end last). */
	const offered = (c: PermissionClass): ReviewAnswerer[] =>
		c === "secrets"
			? ANSWERS.slice(1)
			: c === SECRET_RULES_CLASS
				? ["run", "rules", "reviewer", "you"]
				: ANSWERS;

	function choose(event: Event, c: PermissionClass, who: ReviewAnswerer, now: ReviewAnswerer) {
		// The saved value decides what is marked, so a choice that was refused goes back by itself.
		const group = (event.currentTarget as HTMLElement).closest('[role="radiogroup"]');
		for (const radio of group?.querySelectorAll<HTMLInputElement>("input") ?? []) {
			radio.checked = radio.value === now;
		}
		void changeReview({ perClass: { [c]: who } });
	}
</script>

{#snippet always()}
	<LearnMore label={m["workspace.agents.rows_always"]()} testid="agents-always">
		<p>{m["workspace.agents.escalate_list"]()}</p>
		<p data-testid="agents-never-review">{m["workspace.agents.never_review"]()}</p>
	</LearnMore>
{/snippet}

<TopicBody {setting} intro={m["workspace.agents.intro"]()} testid="agents-rules">
	{#snippet children(view)}
		{@const none = noDecisionModel(view)}
		{#if none}
			<p class={NOTICE_WARN} data-testid="agents-reviewer-disabled">
				{m["code.auto.no_model"]()}
			</p>
		{/if}
		<ReviewNotice {view} log />
		<SettingsCard title={m["workspace.agents.rows"]()} note={m["workspace.agents.rows_detail"]()}>
			{#each PERMISSION_CLASSES as c (c)}
				{@const name = c === "agents" ? m["workspace.agents.row_agents"]() : className(c)}
				{@const now = view.settings.perClass[c] ?? PER_CLASS_DEFAULTS[c]}
				<div class="flex flex-col gap-1 px-4 py-3">
					<span class="text-sm font-medium text-ink first-letter:uppercase">{name}</span>
					{#if c === "loop"}
						<span class="text-sm text-ink-muted" data-testid="agents-row-loop"
							>{m["workspace.agents.row.you"]()} · {m["workspace.agents.row.loop_fixed"]()}</span
						>
					{:else}
						<div
							role="radiogroup"
							aria-label={name}
							class="flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink"
						>
							{#each offered(c) as who (who)}
								<label
									class="flex min-h-8 items-center gap-2 max-lg:min-h-10"
									title={who === "reviewer" && none ? m["code.auto.no_model"]() : undefined}
								>
									<input
										type="radio"
										name="row-{c}"
										value={who}
										class="size-4 accent-accent-solid"
										disabled={who === "reviewer" && none}
										checked={now === who}
										onchange={(event) => choose(event, c, who, now)}
										data-testid="agents-row-{c}-{who}"
									/>
									{answerLabel(who)}
								</label>
								{#if c === SECRET_RULES_CLASS && who === "rules"}
									<SecretRulesInfo />
								{/if}
							{/each}
						</div>
						{#if c === SECRET_RULES_CLASS && now === "rules"}
							<p class="text-xs text-ink-muted" data-testid="agents-row-outside-rules-help">
								{m["workspace.agents.row.rules_help"]()}
							</p>
						{/if}
						{#if c === "secrets"}
							<p class="text-xs text-ink-muted" data-testid="agents-row-secrets-help">
								{m["workspace.agents.row.secrets_help"]()}
							</p>
						{/if}
						{#if none && now === "reviewer"}
							<p class="text-xs text-warn" data-testid="agents-row-{c}-asks">
								{m["workspace.agents.row.reviewer_asks"]()}
							</p>
						{/if}
					{/if}
				</div>
			{/each}
		</SettingsCard>
		{@render always()}
	{/snippet}
</TopicBody>
