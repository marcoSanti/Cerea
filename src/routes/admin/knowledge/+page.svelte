<!--
	The chat's own administration screen for the knowledge pipeline (ADR 0062).

	It lives here rather than in the gateway's console because this is a
	decision about the *product*: which embedding model this deployment uses,
	and what reads its documents. The gateway supplies extraction, embedding and
	a vector store the way it supplies models and quotas; choosing among them
	belongs to whoever runs the application people actually use.

	The configuration and its consequences are on one screen on purpose.
	Changing the embedding model touches **no existing base** — each pins the
	model it was indexed with — so the only way to understand what a change
	means is to see, in the same view, which bases are now on an older model and
	would be re-embedded. That is the "older model" tag, and it is why Reindex
	sits beside it rather than on a page of its own.

	Who may be here is the gateway's decision. This page asks, and renders
	whatever refusal comes back: `user.isAdmin` in this app is derived from a
	HuggingFace organisation claim and has nothing to do with who administers
	*this* deployment.
-->
<script lang="ts">
	import {
		INPUT,
		NOTICE_WARN,
		SELECT_NATIVE,
		CARD_ACTION,
		ERROR,
	} from "#lib/components/overlay/styles.ts";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { formatDateTime } from "#lib/i18n/format.ts";
	import Rich from "#lib/i18n/Rich.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { MAX_PREFIX_LENGTH, detectPreset, validatePrefix } from "#lib/embeddingPrefix.ts";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";
	import type {
		BaseSummary,
		KnowledgeChange,
		KnowledgeSetting,
	} from "#lib/settings/adminKnowledge.ts";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";

	const setting = adminSettings().knowledge;
	const status = $derived(setting.data);

	// Project chat memory is its own category: an administrator still sees it
	// (and can update it), but it is not one of the bases people make.
	const ordinaryBases = $derived((status?.bases ?? []).filter((row) => !row.memory_of));
	const memoryBases = $derived((status?.bases ?? []).filter((row) => row.memory_of));

	// The embedding model waits for Save with its prefixes, unlike other choices: a model with
	// another model's prefixes would index badly, and what is indexed meanwhile keeps them.
	const read = {
		embedding_model: (from: KnowledgeSetting | null) => from?.embedding_model ?? "",
		query_prefix: (from: KnowledgeSetting | null) => from?.query_prefix ?? "",
		passage_prefix: (from: KnowledgeSetting | null) => from?.passage_prefix ?? "",
		chunk_chars: (from: KnowledgeSetting | null) => from?.chunk_chars ?? null,
		chunk_overlap: (from: KnowledgeSetting | null) => from?.chunk_overlap ?? null,
	};
	const embedding = new Draft(() => read.embedding_model(setting.data));
	const queryPrefix = new Draft(() => read.query_prefix(setting.data));
	const passagePrefix = new Draft(() => read.passage_prefix(setting.data));
	const chunkChars = new Draft<number | null>(() => read.chunk_chars(setting.data));
	const chunkOverlap = new Draft<number | null>(() => read.chunk_overlap(setting.data));
	const drafts = {
		embedding_model: embedding,
		query_prefix: queryPrefix,
		passage_prefix: passagePrefix,
		chunk_chars: chunkChars,
		chunk_overlap: chunkOverlap,
	};
	type Field = keyof typeof drafts;
	const FIELDS = Object.keys(drafts) as Field[];
	/** Not `Draft.dirty`: in a prefix, a space at the end is part of it. */
	const changed = (field: Field) => drafts[field].value !== read[field](setting.data);

	const preset = $derived(detectPreset(embedding.value));

	/** Only on request: it fills the two fields, the save still decides. */
	function usePreset() {
		if (!preset) return;
		queryPrefix.value = preset.query;
		passagePrefix.value = preset.passage;
	}

	function prefixProblem(value: string): string | null {
		const problem = validatePrefix(value);
		if (!problem) return null;
		return value.length > MAX_PREFIX_LENGTH
			? m["admin.knowledge.prefix.too_long"]({ max: MAX_PREFIX_LENGTH })
			: m["admin.knowledge.prefix.control"]();
	}
	const queryProblem = $derived(prefixProblem(queryPrefix.value));
	const passageProblem = $derived(prefixProblem(passagePrefix.value));
	const charsBad = $derived(
		!Number.isInteger(chunkChars.value) ||
			Number(chunkChars.value) < 80 ||
			Number(chunkChars.value) > 20000
	);
	const overlapBad = $derived(
		!Number.isInteger(chunkOverlap.value) ||
			Number(chunkOverlap.value) < 0 ||
			Number(chunkOverlap.value) > 5000
	);

	/** What a saved change of the embedding setup means for the bases there are. */
	let savedNotice = $state<string | null>(null);

	async function save() {
		const fields = FIELDS.filter(changed);
		const from = new Map(fields.map((field) => [field, drafts[field].over]));
		const change = Object.fromEntries(
			fields.map((field) => [field, drafts[field].value])
		) as Partial<KnowledgeChange>;
		const settle = FIELDS.map((field) => drafts[field].sending());
		savedNotice = null;
		const kept = await setting.save(change, {
			unchanged: (now) => fields.every((field) => read[field](now) === from.get(field)),
		});
		settle.forEach((done) => done(kept));
		const stale = setting.data?.stale_base_count ?? 0;
		const setup: Field[] = ["embedding_model", "query_prefix", "passage_prefix"];
		if (kept && stale > 0 && setup.some((field) => fields.includes(field)))
			savedNotice = m["admin.knowledge.saved_stale"]({ count: stale });
	}
	offerDraft(() => ({
		dirty: FIELDS.some(changed),
		invalid: Boolean(queryProblem || passageProblem) || charsBad || overlapBad,
		busy: setting.busy,
		save,
		discard: () => FIELDS.forEach((field) => drafts[field].reset()),
	}));

	let reindexing = $state<string | null>(null);
	let reindexFailure = $state<string | null>(null);
	let notice = $state<string | null>(null);

	async function reindex(target: BaseSummary) {
		reindexing = target.id;
		reindexFailure = null;
		notice = null;
		try {
			const response = await fetch(`${base}/api/v2/admin/knowledge/reindex`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ base_id: target.id }),
			});
			if (!response.ok) {
				reindexFailure =
					(await response.text()) ||
					m["admin.knowledge.gateway_answered"]({ status: response.status });
				return;
			}
			notice = m["admin.knowledge.reindexing_notice"]({ name: target.name });
			await setting.load();
		} catch {
			reindexFailure = m["admin.common.save_failed"]();
		} finally {
			reindexing = null;
		}
	}
</script>

<svelte:head><title>{m["admin.knowledge.page_title"]()}</title></svelte:head>

{#snippet code(text: string)}<code class="text-xs">{text}</code>{/snippet}

<TopicBody {setting} intro={m["admin.knowledge.description"]()}>
	{#snippet children(status)}
		{@const seconds = Math.round(status.propagation_seconds)}
		{#if status.detail}
			<p class={NOTICE_WARN}>{status.detail}</p>
		{/if}

		<SettingsCard
			title={m["admin.knowledge.pipeline.title"]()}
			note={seconds <= 0
				? status.source === "console"
					? m["admin.knowledge.pipeline.decided_here_now"]()
					: m["admin.knowledge.pipeline.decided_env_now"]()
				: status.source === "console"
					? m["admin.knowledge.pipeline.decided_here"]({ seconds })
					: m["admin.knowledge.pipeline.decided_env"]({ seconds })}
		>
			<SettingRow
				label={m["admin.knowledge.embedding.label"]()}
				for="knowledge-embedding"
				description={status.available_embedding_models.length === 0
					? m["admin.knowledge.embedding.none"]()
					: m["admin.knowledge.embedding.hint"]()}
			>
				<select
					id="knowledge-embedding"
					class="{SELECT_NATIVE} sm:w-full"
					bind:value={embedding.value}
					disabled={status.available_embedding_models.length === 0}
					data-testid="knowledge-embedding"
				>
					{#if !status.embedding_model}
						<option value="" disabled>{m["admin.knowledge.embedding.choose"]()}</option>
					{:else if !status.available_embedding_models.includes(status.embedding_model)}
						<option value={status.embedding_model}>{status.embedding_model}</option>
					{/if}
					{#each status.available_embedding_models as name (name)}
						<option value={name}>{name}</option>
					{/each}
				</select>
			</SettingRow>
			<div class="flex flex-col gap-2 p-4">
				<div class="grid gap-3 sm:grid-cols-2">
					<label class="flex flex-col gap-1">
						<span class="text-sm font-medium text-ink">{m["admin.knowledge.prefix.query"]()}</span>
						<input
							type="text"
							data-testid="query-prefix"
							class="{INPUT} font-mono"
							bind:value={queryPrefix.value}
							onkeydown={saveOnEnter}
							autocomplete="off"
						/>
						{#if queryProblem}<span class="text-xs text-danger">{queryProblem}</span>{/if}
					</label>
					<label class="flex flex-col gap-1">
						<span class="text-sm font-medium text-ink">{m["admin.knowledge.prefix.passage"]()}</span
						>
						<input
							type="text"
							data-testid="passage-prefix"
							class="{INPUT} font-mono"
							bind:value={passagePrefix.value}
							onkeydown={saveOnEnter}
							autocomplete="off"
						/>
						{#if passageProblem}<span class="text-xs text-danger">{passageProblem}</span>{/if}
					</label>
				</div>
				<p class="text-xs text-ink-muted">{m["admin.knowledge.prefix.help"]()}</p>
				<button
					type="button"
					data-testid="prefix-preset"
					class="min-h-8 w-fit text-sm text-accent hover:underline disabled:text-ink-faint disabled:no-underline max-lg:min-h-11"
					disabled={!preset}
					onclick={usePreset}>{m["admin.knowledge.prefix.preset"]()}</button
				>
				{#if savedNotice}
					<p class={NOTICE_WARN} role="status" data-testid="knowledge-saved-stale">{savedNotice}</p>
				{/if}
			</div>
			<SettingRow
				label={m["admin.knowledge.chunk.chars"]()}
				for="knowledge-chunk-chars"
				description={m["admin.knowledge.chunk.hint"]()}
			>
				<input
					id="knowledge-chunk-chars"
					type="number"
					inputmode="numeric"
					min="80"
					max="20000"
					class="{INPUT} !w-28"
					bind:value={chunkChars.value}
					onkeydown={saveOnEnter}
					aria-invalid={charsBad}
				/>
			</SettingRow>
			<SettingRow label={m["admin.knowledge.chunk.overlap"]()} for="knowledge-chunk-overlap">
				<input
					id="knowledge-chunk-overlap"
					type="number"
					inputmode="numeric"
					min="0"
					max="5000"
					class="{INPUT} !w-28"
					bind:value={chunkOverlap.value}
					onkeydown={saveOnEnter}
					aria-invalid={overlapBad}
				/>
			</SettingRow>
		</SettingsCard>

		{#snippet readerHint()}
			{#if status.available_extractor_models.length === 0}
				{m["admin.knowledge.extractor.none"]()}
			{:else if status.extractor_source === "env"}
				<Rich
					parts={m["admin.knowledge.extractor.env_hint"].parts({ name: "CHAT_OCR_MODEL" })}
					tags={{ code }}
				/>
			{:else}
				{m["admin.knowledge.extractor.hint"]()}
			{/if}
		{/snippet}
		<SettingsCard title={m["admin.knowledge.extractor.label"]()}>
			<SettingRow
				label={m["admin.knowledge.extractor.label"]()}
				for="knowledge-reader"
				description={readerHint}
			>
				{#if status.extractor_source === "env"}
					<p class="text-sm text-ink">{status.extractor_model}</p>
				{:else}
					<select
						id="knowledge-reader"
						class="{SELECT_NATIVE} sm:w-full"
						value={status.extractor_model ?? ""}
						disabled={status.available_extractor_models.length === 0}
						onchange={(event) => {
							const extractor_model = event.currentTarget.value;
							void setting.save({ extractor_model }, { shown: { extractor_model } });
						}}
						data-testid="knowledge-reader"
					>
						{#each status.available_extractor_models as candidate (candidate.id)}
							<option value={candidate.id}>
								{candidate.local
									? m["admin.knowledge.extractor.local_option"]({ id: candidate.id })
									: candidate.id}
							</option>
						{/each}
					</select>
				{/if}
			</SettingRow>
		</SettingsCard>

		{#if reindexFailure}<p class={ERROR} role="alert">{reindexFailure}</p>{/if}
		{#if notice}<p class="text-sm text-ink-muted" role="status">{notice}</p>{/if}

		{#snippet baseTable(rows: BaseSummary[])}
			<div class="overflow-x-auto rounded-lg border border-line bg-surface px-4 py-2">
				<table class="w-full text-sm">
					<thead class="text-left text-xs text-ink-faint uppercase">
						<tr>
							<th class="py-2 pr-3">{m["admin.knowledge.bases.col.base"]()}</th>
							<th class="py-2 pr-3">{m["admin.knowledge.bases.col.owner"]()}</th>
							<th class="py-2 pr-3">{m["admin.knowledge.bases.col.embedded_with"]()}</th>
							<th class="py-2 pr-3 text-right">{m["admin.knowledge.bases.col.documents"]()}</th>
							<th class="py-2 pr-3 text-right">{m["admin.knowledge.bases.col.passages"]()}</th>
							<th class="py-2"></th>
						</tr>
					</thead>
					<tbody>
						{#each rows as row (row.id)}
							<tr class="border-t border-line-quiet">
								<td class="py-2 pr-3">
									<div>{row.name}</div>
									{#if row.memory_of}
										<div class="text-xs text-ink-faint" data-testid="memory-base-project">
											{m["admin.knowledge.bases.memory.project"]({
												name: row.memory_of.project_name,
											})}
										</div>
									{/if}
									{#if row.description}
										<div class="text-xs text-ink-faint">{row.description}</div>
									{/if}
								</td>
								<td class="py-2 pr-3">
									<div>{row.owner_email ?? m["admin.knowledge.erased"]()}</div>
									{#if row.group_name}
										<div class="text-xs text-ink-faint">{row.group_name}</div>
									{/if}
								</td>
								<td class="py-2 pr-3 whitespace-nowrap">
									{row.embedding_model ?? m["admin.knowledge.bases.not_indexed"]()}
									{#if row.stale}
										<span class="ml-1 rounded-sm bg-warn-subtle px-1.5 py-0.5 text-xs text-warn"
											>{row.prefix_stale
												? m["admin.knowledge.bases.older_prefix"]()
												: m["admin.knowledge.bases.older_model"]()}</span
										>
									{/if}
								</td>
								<td class="py-2 pr-3 text-right whitespace-nowrap">
									{row.document_count}
									{#if row.failed_count > 0}
										<span class="ml-1 rounded bg-danger-subtle px-1.5 py-0.5 text-xs text-danger"
											>{m["admin.knowledge.bases.failed"]({ count: row.failed_count })}</span
										>
									{/if}
								</td>
								<td class="py-2 pr-3 text-right">{row.chunk_count}</td>
								<td class="py-2 text-right">
									<button
										type="button"
										onclick={() => reindex(row)}
										disabled={reindexing !== null || !setting.data?.ready}
										class={CARD_ACTION}
									>
										{reindexing === row.id
											? m["admin.knowledge.bases.reindexing"]()
											: m["admin.knowledge.bases.reindex"]()}
									</button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/snippet}

		<section class="flex flex-col gap-3">
			<div class="flex flex-col gap-1">
				<h2 class="text-md font-semibold text-ink">{m["admin.knowledge.bases.title"]()}</h2>
				<p class="text-sm text-ink-muted">
					{#if status.stale_base_count > 0}
						{m["admin.knowledge.bases.stale"]({
							stale: status.stale_base_count,
							total: status.bases.length,
						})}
					{:else}
						{m["admin.knowledge.bases.current"]()}
					{/if}
				</p>
			</div>

			{#if status.bases.length === 0}
				<p class="text-sm text-ink-faint">
					{m["admin.knowledge.bases.none"]()}
				</p>
			{:else}
				{#if ordinaryBases.length > 0}
					{@render baseTable(ordinaryBases)}
				{/if}
				{#if memoryBases.length > 0}
					<div class="flex flex-col gap-1 pt-2" data-testid="memory-bases">
						<h3 class="text-sm font-medium">{m["admin.knowledge.bases.memory.title"]()}</h3>
						<p class="text-xs text-ink-faint">
							{m["admin.knowledge.bases.memory.description"]()}
						</p>
					</div>
					{@render baseTable(memoryBases)}
				{/if}
			{/if}
		</section>

		{#if status.history.length > 0}
			<section class="flex flex-col gap-3">
				<div class="flex flex-col gap-1">
					<h2 class="text-md font-semibold text-ink">{m["admin.knowledge.history.title"]()}</h2>
					<p class="text-xs text-ink-faint">
						{m["admin.knowledge.history.description"]()}
					</p>
				</div>
				<ul class="flex flex-col gap-2 rounded-lg border border-line bg-surface px-4 py-2 text-sm">
					{#each status.history as entry (entry.id)}
						<li class="border-line-quiet pt-2 not-first:border-t">
							<div class="text-xs text-ink-faint">
								{formatDateTime(entry.created_at)} · {entry.changed_by ??
									m["admin.knowledge.erased"]()}
							</div>
							<div>
								{entry.embedding_model ?? m["admin.knowledge.history.no_embedding"]()} · {entry.extractor_model ??
									m["admin.knowledge.history.no_reader"]()}
							</div>
							{#if entry.reason}
								<div class="text-xs text-ink-faint">{entry.reason}</div>
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	{/snippet}
</TopicBody>
