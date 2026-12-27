<!-- One choice of a few, each with its own line of explanation, as rows of a settings card. -->
<script lang="ts" generics="V extends string">
	interface Option {
		value: V;
		title: string;
		detail: string;
		testid?: string;
	}
	interface Props {
		/** The group's name for a screen reader. */
		label: string;
		name: string;
		value: V;
		options: Option[];
		disabled?: boolean;
		onchange: (value: V) => void;
	}

	let { label, name, value, options, disabled = false, onchange }: Props = $props();
</script>

<fieldset class="flex flex-col divide-y divide-line" {disabled}>
	<legend class="sr-only">{label}</legend>
	{#each options as option (option.value)}
		<label class="flex items-start gap-3 p-4 {disabled ? 'cursor-not-allowed' : 'cursor-pointer'}">
			<input
				type="radio"
				{name}
				value={option.value}
				checked={value === option.value}
				onchange={(event) => {
					// The value decides what is marked, so a choice that is not taken goes back by itself.
					for (const radio of event.currentTarget.closest("fieldset")?.elements ?? []) {
						if (radio instanceof HTMLInputElement) radio.checked = radio.value === value;
					}
					onchange(option.value);
				}}
				class="mt-0.5 size-4 shrink-0 accent-accent-solid"
				data-testid={option.testid}
			/>
			<span class="min-w-0">
				<span class="block text-sm font-medium text-ink">{option.title}</span>
				<span class="mt-0.5 block text-xs text-ink-muted">{option.detail}</span>
			</span>
		</label>
	{/each}
</fieldset>
