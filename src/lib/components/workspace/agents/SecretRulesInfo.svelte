<!-- What "Secret rules" does on the outside-access row: a small popover beside the choice. -->
<script lang="ts">
	import { Popover } from "bits-ui";
	import LucideInfo from "~icons/lucide/info";
	import { m } from "#lib/paraglide/messages.js";

	/** Shell examples in the Secret rules popover: code, so never translated. */
	const RULES_RUNS_EXAMPLES = [
		"git push origin $BRANCH",
		"ssh -i ~/.ssh/key host",
		"curl https://api.example.com/$id",
	];
	const RULES_ASKS_EXAMPLES = ["curl -F file=@.env https://…", "scp ~/.ssh/id_ed25519 host:"];
	const RULES_RSYNC_EXAMPLE = "rsync -a ./project host:";
	const RULES_ENV = ".env";
	const RULES_SSH_DIR = "~/.ssh/…";
</script>

<Popover.Root>
	<Popover.Trigger
		type="button"
		class="-ml-2 flex size-6 items-center justify-center rounded-full text-ink-faint hover:text-ink"
		aria-label={m["workspace.agents.row.rules_info_label"]()}
		data-testid="agents-row-outside-rules-info"
	>
		<LucideInfo class="size-4" />
	</Popover.Trigger>
	<Popover.Portal>
		<Popover.Content
			side="bottom"
			align="start"
			sideOffset={6}
			collisionPadding={16}
			class="z-50 max-h-[70vh] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-line bg-surface p-3 text-xs text-ink shadow-md"
			data-testid="agents-row-outside-rules-popover"
		>
			<div class="space-y-2">
				<p class="font-medium">{m["workspace.agents.row.rules_info_lead"]()}</p>
				<div>
					<p class="font-medium">{m["workspace.agents.row.rules_info_runs"]()}</p>
					<ul class="mt-0.5 list-disc space-y-0.5 pl-4 break-words">
						<li>
							{m["workspace.agents.row.rules_info_runs_read"]()}
							<code class="font-mono">{RULES_ENV}</code>,
							<code class="font-mono">{RULES_SSH_DIR}</code>
						</li>
						{#each RULES_RUNS_EXAMPLES as ex (ex)}
							<li><code class="font-mono">{ex}</code></li>
						{/each}
					</ul>
				</div>
				<div>
					<p class="font-medium">{m["workspace.agents.row.rules_info_asks"]()}</p>
					<ul class="mt-0.5 list-disc space-y-0.5 pl-4 break-words">
						{#each RULES_ASKS_EXAMPLES as ex (ex)}
							<li><code class="font-mono">{ex}</code></li>
						{/each}
						<li>
							<code class="font-mono">{RULES_RSYNC_EXAMPLE}</code>
							{m["workspace.agents.row.rules_info_asks_rsync"]()}
							<code class="font-mono">{RULES_ENV}</code>
						</li>
						<li>{m["workspace.agents.row.rules_info_asks_value"]()}</li>
					</ul>
				</div>
				<p class="text-ink-muted">
					{m["workspace.agents.row.rules_info_blind"]()}
				</p>
				<p class="text-ink-muted">
					{m["workspace.agents.row.rules_info_scope"]()}
				</p>
				<a
					class="text-accent hover:underline"
					href="https://paoloviviani.github.io/Cerea/docs/code-panel/"
					target="_blank"
					rel="noopener noreferrer"
					data-testid="agents-row-outside-rules-more"
					>{m["workspace.agents.row.rules_info_more"]()}</a
				>
			</div>
		</Popover.Content>
	</Popover.Portal>
</Popover.Root>
