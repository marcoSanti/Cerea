/**
 * Typed values on a settings screen: they are kept only when the user presses Save.
 *
 * `Draft` is one field: what was typed over what is saved. `offerDraft` hands the screen's typed
 * fields to `SettingsFrame`, which draws the one Save bar and asks before they are lost.
 */

const norm = (value: unknown) => (typeof value === "string" ? value.trim() : value);

export class Draft<T extends string | number | null> {
	#saved: () => T;
	#typed = $state.raw<{ value: T; over: T } | null>(null);

	constructor(saved: () => T) {
		this.#saved = saved;
	}

	get value(): T {
		return this.#typed ? this.#typed.value : this.#saved();
	}
	set value(value: T) {
		const saved = this.#saved();
		this.#typed = value === saved ? null : { value, over: this.#typed?.over ?? saved };
	}
	/** What the user started from, for `RemoteSetting.save`'s `unchanged`. */
	get over(): T {
		return this.#typed ? this.#typed.over : this.#saved();
	}
	/** Blank space at the ends is not kept by the server, so it is not a change. */
	get dirty(): boolean {
		return this.#typed !== null && norm(this.#typed.value) !== norm(this.#saved());
	}
	reset() {
		this.#typed = null;
	}
	/**
	 * Call when a save starts, and the answer once it is over, with whether it was kept. What was
	 * typed while it ran is not part of it, and stays.
	 */
	sending(): (kept: boolean) => void {
		const sent = this.value;
		return (kept) => {
			if (kept && this.value === sent) this.reset();
			else this.rebase();
		};
	}
	/** Someone else's newer value was loaded: from now on the user is typing over that one. */
	rebase() {
		if (this.#typed) this.#typed = { value: this.#typed.value, over: this.#saved() };
	}
}

export interface OfferedDraft {
	dirty: boolean;
	/** Something typed cannot be saved as it is. */
	invalid?: boolean;
	busy?: boolean;
	save: () => void;
	discard: () => void;
}

let offered = $state.raw<(() => OfferedDraft) | null>(null);

export const topicDraft = {
	get current(): OfferedDraft | null {
		return offered?.() ?? null;
	},
};

/** Call while a component is being set up. One screen offers one draft. */
export function offerDraft(draft: () => OfferedDraft): void {
	$effect(() => {
		offered = draft;
		return () => {
			if (offered === draft) offered = null;
		};
	});
}

/** Enter in a one-line field is Save, as in any form. */
export function saveOnEnter(event: KeyboardEvent): void {
	const draft = topicDraft.current;
	if (event.key !== "Enter" || event.isComposing || !draft?.dirty) return;
	event.preventDefault();
	if (!draft.invalid && !draft.busy) draft.save();
}
