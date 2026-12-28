/** The file replacements undone since the chat was read, by the change's id. */
import { SvelteSet } from "svelte/reactivity";

export const undoneChanges = new SvelteSet<string>();
