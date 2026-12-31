/**
 * The connector whose own screen is open in Resources > Remote connectors (the user's and the
 * built-in ones) or Local connectors (a computer's). One that is gone from the lists, removed here or
 * with its computer, is closed.
 */
import { onDestroy, untrack } from "svelte";
import { fromStore } from "svelte/store";
import { offerItem } from "#lib/settings/topicItem.svelte.ts";
import { connectors } from "#lib/stores/mcpConnectors.ts";
import { allMcpServers } from "#lib/stores/mcpServers.ts";
import { localConnectorText } from "#lib/localConnectorText.ts";

const added = fromStore(connectors);
const configured = fromStore(allMcpServers);

let id = $state<string | null>(null);
let dirty = $state(false);

export const openConnector = {
	get current(): { id: string; name: string; local: boolean } | null {
		if (id === null) return null;
		const connector = added.current.find((entry) => entry.id === id);
		if (connector?.local)
			return { id, name: localConnectorText(connector.local).name, local: true };
		const name = connector?.name ?? configured.current.find((entry) => entry.id === id)?.name;
		return name === undefined ? null : { id, name, local: false };
	},
	/** Text typed on its screen would be lost. */
	get dirty() {
		return dirty;
	},
	set dirty(value: boolean) {
		dirty = value;
	},
	open(connector: string) {
		id = connector;
	},
	close() {
		id = null;
		dirty = false;
	},
};

/** Call while a connectors screen is being set up: an open connector is a level of its own. */
export function offerOpenConnector(): void {
	offerItem(() =>
		openConnector.current
			? {
					key: "connector",
					title: openConnector.current.name,
					close: openConnector.close,
					dirty: openConnector.dirty,
				}
			: null
	);
	// One that is gone stays closed, also if a later list has it again.
	$effect(() => {
		if (!openConnector.current) untrack(openConnector.close);
	});
	onDestroy(openConnector.close);
}
