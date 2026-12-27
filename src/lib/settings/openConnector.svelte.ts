/**
 * The connector whose own screen is open in Resources > Connectors, whichever list it comes from
 * (the user's, the built-in ones, a computer's). One that is gone from the lists, removed here or
 * with its computer, is closed.
 */
import { fromStore } from "svelte/store";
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
