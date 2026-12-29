/**
 * One item opened inside a settings screen: a skill, a knowledge base, a model. It is a level of
 * its own: `SettingsFrame` titles the screen with it, its arrow goes up to the screen's list, and
 * so does the phone's Back, through a history entry the item holds (shallow: the address stays).
 */
import { goto } from "$app/navigation";
import { page } from "$app/state";
import { untrack } from "svelte";

export interface TopicItem {
	/** Which kind, where a screen has more than one list. */
	key?: string;
	title: string;
	close: () => void;
	/** Text typed in it would be lost. */
	dirty?: boolean;
}

let offered = $state.raw<(() => TopicItem | null)[]>([]);
let asking = $state.raw<(() => void) | null>(null);

export const topicItem = {
	get current(): TopicItem | null {
		for (const item of offered) {
			const open = item();
			if (open) return open;
		}
		return null;
	},
	/** What to do once the user agrees to lose the typed text; null when nothing is asked. */
	get asking() {
		return asking;
	},
	answer(discard: boolean) {
		const then = asking;
		asking = null;
		if (discard) then?.();
	},
	/** Up to the list, asking first when text would be lost. */
	leave() {
		const item = topicItem.current;
		if (!item) return;
		if (item.dirty) asking = item.close;
		else item.close();
	},
};

const push = () => void goto("", { shallow: true, state: { settingsItem: true } });

/**
 * Call while a component is being set up. `item` is null while its list is shown. `addressed`: the
 * item has an address of its own (`?schedule=<id>`), so the browser's history already holds it.
 */
export function offerItem(item: () => TopicItem | null, { addressed = false } = {}): void {
	// An item the address itself opened has no list behind it in the history.
	let holdsEntry = false;
	let wasOpen: boolean | null = null;

	$effect(() => {
		untrack(() => (offered = [...offered, item]));
		return () => {
			offered = offered.filter((entry) => entry !== item);
			asking = null;
		};
	});

	if (addressed) return;

	const open = $derived(item() !== null);
	$effect(() => {
		const before = wasOpen;
		wasOpen = open;
		if (before === null || open === before) return;
		if (open) {
			holdsEntry = true;
			push();
		} else if (holdsEntry) {
			holdsEntry = false;
			// Only over an entry of the item's own, never out of the screen.
			if (untrack(() => page.state.settingsItem)) history.back();
		}
	});

	$effect(() => {
		const back = () => {
			const now = item();
			if (!holdsEntry || !now) return;
			if (now.dirty) {
				// The browser has already gone back: take the entry again, and ask.
				push();
				asking = now.close;
				return;
			}
			holdsEntry = false;
			now.close();
		};
		addEventListener("popstate", back);
		return () => removeEventListener("popstate", back);
	});
}
