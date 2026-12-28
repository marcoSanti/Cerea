<!--
	The frame of Settings, Resources, Administration and Tools (ADR 0175): a grouped list of screens, and one topic
	per screen. An item opened inside a topic (a skill, a knowledge base) is one level more
	(`offerItem`): it titles the screen, and the arrow goes up to the topic.

	Below `lg` the list is a screen (`home`), and a topic another one, with an arrow up to the list.
	From `lg` up the list stays on the left and the topic is beside it, so `home` opens the first
	topic there. "Back to chat" is on every screen: in the phone's top bar, and above the list or the
	title where there is no top bar.

	Choices save at once and say "Saved" beside the title. Typed text is a draft (`offerDraft`):
	while there is one, the Save bar stands under the column, and leaving the screen asks first.

	The page scrolls in its own pane, not the window: the root shell is `fixed h-dvh
	overflow-hidden`, so `h-full min-h-0` bounds the frame to the row it is given.
-->
<script lang="ts">
	import type { Snippet } from "svelte";
	import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
	import { m } from "#lib/paraglide/messages.js";
	import BackToChat from "#lib/components/settings/BackToChat.svelte";
	import SettingsMenu from "#lib/components/settings/SettingsMenu.svelte";
	import SaveBar from "#lib/components/settings/SaveBar.svelte";
	import ConfirmDialog from "#lib/components/settings/ConfirmDialog.svelte";
	import type { SettingsMenuGroup } from "#lib/settings/menu.ts";
	import { topicDraft } from "#lib/settings/draft.svelte.ts";
	import { topicItem } from "#lib/settings/topicItem.svelte.ts";
	import { saveNote } from "#lib/settings/saveNote.svelte.ts";
	import { useSettingsStore } from "#lib/stores/settings.ts";
	import { setMobileHeader } from "#lib/stores/mobileHeader.svelte.ts";
	import { PAGE_TITLE } from "#lib/components/overlay/styles.ts";
	import LucideChevronLeft from "~icons/lucide/chevron-left";
	import LucideCheck from "~icons/lucide/check";

	interface Props {
		/** The area: "Administration". */
		title: string;
		/** Names the list for a screen reader. */
		label: string;
		groups: SettingsMenuGroup[];
		/** The `key` of the topic at this address; null on the list itself. */
		current: string | null;
		/** The list's own address. */
		home: string;
		/** Something at the end of the list's title row (a link out). */
		actions?: Snippet;
		children?: Snippet;
	}

	let { title, label, groups, current, home, actions, children }: Props = $props();

	const topics = $derived(groups.flatMap((group) => group.topics));
	const topic = $derived(topics.find((entry) => entry.key === current) ?? null);
	const settings = useSettingsStore();
	const saved = $derived(saveNote.visible || $settings?.recentlySaved === true);

	let pane = $state<HTMLElement>();

	// The list has nothing to show beside itself on a wide screen: open its first topic.
	$effect(() => {
		if (current !== null) return;
		const wide = window.matchMedia("(min-width: 64rem)");
		const open = () => {
			const first = topics[0];
			if (wide.matches && first) void goto(first.href, { replaceState: true });
		};
		open();
		wide.addEventListener("change", open);
		return () => wide.removeEventListener("change", open);
	});

	// The arrow up is the browser's Back when the list is the entry before this one, so that going
	// down and up again does not pile up history; otherwise it opens the list in this one's place.
	let listIsBehind = false;
	// The screen opened from the list: Back from an item with an address of its own returns to it.
	let underList: string | null = null;
	afterNavigate(({ from, to, type, shallow }) => {
		// An item opened over this screen: still the same screen.
		if (shallow) return;
		const path = (url: URL | undefined | null) => (url ? url.pathname + url.search : null);
		const here = path(to?.url);
		if (type === "link" && path(from?.url) === home) underList = here;
		// The same address again, further on in the history.
		else if (type !== "popstate" && here === underList) underList = null;
		listIsBehind = underList !== null && here === underList;
		if (path(from?.url) !== path(to?.url)) {
			saveNote.clear();
			pane?.scrollTo({ top: 0 });
		}
	});
	const item = $derived(topicItem.current);
	function up(event: MouseEvent) {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
		event.preventDefault();
		if (item) topicItem.leave();
		else if (listIsBehind) history.back();
		else void goto(home, { replaceState: true });
	}

	// On opening or closing an item, not when what is typed in it renames it.
	const openItem = $derived(item && (item.key ?? "item"));
	$effect(() => {
		void openItem;
		pane?.scrollTo({ top: 0 });
	});

	// Typed text that is not saved yet is not dropped by a tap elsewhere.
	const draft = $derived(topicDraft.current);
	let leavingTo = $state<{ url: URL; delta?: number; outside: boolean } | null>(null);
	let discarding = false;
	beforeNavigate((navigation) => {
		// Opening an item leaves nothing: the screen under it keeps its draft.
		if (navigation.shallow) return;
		if (discarding || !(topicDraft.current?.dirty || topicItem.current?.dirty)) return;
		navigation.cancel();
		// Closing or reloading the page: the browser asks in its own words.
		if (navigation.type === "leave" || !navigation.to) return;
		leavingTo = {
			url: navigation.to.url,
			delta: navigation.type === "popstate" ? navigation.delta : undefined,
			outside: navigation.willUnload,
		};
	});
	function leave() {
		const going = leavingTo;
		leavingTo = null;
		if (!going) return;
		topicDraft.current?.discard();
		discarding = true;
		const done = () => (discarding = false);
		if (going.outside) location.assign(going.url);
		else if (going.delta) {
			addEventListener("popstate", () => setTimeout(done), { once: true });
			history.go(going.delta);
		} else void goto(going.url).finally(done);
	}

	$effect(() => setMobileHeader(phoneBar));
</script>

{#snippet phoneBar()}
	<div class="flex w-full justify-center"><BackToChat /></div>
{/snippet}

<div class="mx-auto flex h-full min-h-0 w-full max-w-6xl" data-testid="settings-frame">
	<div
		class="scrollbar-custom min-h-0 w-full shrink-0 flex-col gap-4 overflow-y-auto px-4 py-5 sm:px-6 lg:flex lg:w-72 lg:border-r lg:border-line lg:px-3 {topic
			? 'hidden'
			: 'flex'}"
	>
		<BackToChat class="max-md:hidden" />
		<div class="flex items-center justify-between gap-3 px-1 lg:px-2.5">
			<svelte:element this={topic ? "p" : "h1"} class="{PAGE_TITLE} min-w-0 lg:text-base"
				>{title}</svelte:element
			>
			{@render actions?.()}
		</div>
		<SettingsMenu {label} {groups} {current} />
	</div>

	<div class="min-h-0 min-w-0 flex-1 flex-col {topic ? 'flex' : 'hidden lg:flex'}">
		{#if topic}
			<header class="flex flex-col gap-1 px-4 pt-4 pb-3 sm:px-6 lg:pt-6">
				<div class="flex items-center justify-between gap-3 {item ? '' : 'lg:hidden'}">
					<a
						href={item ? topic.href : home}
						onclick={up}
						data-testid="settings-up"
						class="-ml-2 flex min-h-11 items-center gap-1 rounded-lg pr-3 pl-1 text-sm text-ink-muted no-underline hover:bg-hover hover:text-ink focus-visible:shadow-focus focus-visible:outline-hidden"
					>
						<LucideChevronLeft class="size-5 shrink-0" />
						{item ? topic.label : title}
					</a>
					<BackToChat class="max-md:hidden lg:hidden" />
				</div>
				<div class="flex min-h-8 items-center justify-between gap-3">
					<h1 class="min-w-0 text-lg font-semibold break-words text-ink">
						{item?.title || topic.label}
					</h1>
					<span role="status" class="shrink-0">
						{#if saved}
							<span class="flex items-center gap-1 text-sm text-ok" data-testid="settings-saved">
								<LucideCheck class="size-4" />
								{m["settings.save_bar.saved"]()}
							</span>
						{:else if saveNote.failed}
							<span class="text-sm text-danger" data-testid="settings-not-saved">
								{m["admin.common.save_failed"]()}
							</span>
						{/if}
					</span>
				</div>
			</header>
			<div
				bind:this={pane}
				class="scrollbar-custom min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-8 sm:px-6"
				data-testid="settings-pane"
			>
				{@render children?.()}
			</div>
			{#if draft?.dirty && !item}
				<div class="px-4 sm:px-6">
					<SaveBar
						docked
						dirty
						busy={draft.busy}
						saveDisabled={draft.invalid}
						onsave={draft.save}
						ondiscard={draft.discard}
					/>
				</div>
			{/if}
		{:else}
			{@render children?.()}
		{/if}
	</div>
</div>

{#if leavingTo || topicItem.asking}
	<ConfirmDialog
		title={m["settings.leave.title"]()}
		body={m["settings.leave.body"]()}
		cancel={m["settings.leave.stay"]()}
		confirm={m["settings.leave.discard"]()}
		testid="settings-leave"
		oncancel={() => {
			leavingTo = null;
			topicItem.answer(false);
		}}
		onconfirm={() => (leavingTo ? leave() : topicItem.answer(true))}
	/>
{/if}
