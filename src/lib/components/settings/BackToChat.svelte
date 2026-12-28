<!--
	The way out of Settings, Resources, Administration and Tools: back to the chat (or agent session) the
	user was on. It says so in words, and is on every screen at every depth, apart from the arrow
	that goes up one level.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { lastChat } from "#lib/stores/lastChat.svelte.ts";
	import LucideMessageSquare from "~icons/lucide/message-square";

	let { class: classNames = "" }: { class?: string } = $props();
</script>

<a
	href={lastChat.current.href}
	data-testid="back-to-chat"
	class="flex min-h-9 w-fit max-w-full items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-accent no-underline hover:bg-hover focus-visible:shadow-focus focus-visible:outline-hidden max-lg:min-h-11 {classNames}"
>
	<LucideMessageSquare class="size-4 shrink-0" />
	<span class="truncate"
		>{lastChat.current.kind === "session"
			? m["settings.frame.back_to_session"]()
			: m["settings.frame.back_to_chat"]()}</span
	>
</a>
