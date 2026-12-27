<!-- One question before a step that is worth a second look: a choice for all users, lost text. -->
<script lang="ts">
	import Modal from "#lib/components/Modal.svelte";
	import { DANGER_SOLID, SECONDARY } from "#lib/components/overlay/styles.ts";

	interface Props {
		title: string;
		body: string;
		cancel: string;
		confirm: string;
		testid?: string;
		oncancel: () => void;
		onconfirm: () => void;
	}

	let { title, body, cancel, confirm, testid, oncancel, onconfirm }: Props = $props();
	const id = $props.id();
</script>

<Modal sheet width="sm:max-w-md" labelledBy={id} onclose={oncancel}>
	<div class="flex flex-col gap-4 p-5" data-testid={testid}>
		<div>
			<h2 {id} class="text-md font-semibold text-ink">{title}</h2>
			<p class="mt-1 text-sm text-ink-muted">{body}</p>
		</div>
		<div class="flex justify-end gap-2 max-sm:flex-col-reverse">
			<button type="button" class="{SECONDARY} max-sm:justify-center" onclick={oncancel}>
				{cancel}
			</button>
			<button type="button" class="{DANGER_SOLID} max-sm:justify-center" onclick={onconfirm}>
				{confirm}
			</button>
		</div>
	</div>
</Modal>
