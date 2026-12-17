import type { NodeInfo } from "./nodeRuntime";
import type { Galopin } from "./galopin";

/**
 * The app's own Node, resolved once and kept: every galopin the app starts gets its directory
 * first on PATH, so the connectors of `mcp.json` that are `#!/usr/bin/env node` scripts find a
 * node. This used to happen only when the user set up the app's browser, so a galopin started by
 * a restart of the app (a Dock launch has no node on its PATH) could not start them.
 */
export function createAppNode(resolve: () => NodeInfo | undefined, onError: (e: unknown) => void) {
	let found: NodeInfo | undefined;
	return {
		get(): NodeInfo | undefined {
			if (found) return found;
			try {
				found = resolve();
			} catch (e) {
				onError(e);
			}
			return found;
		},
		/** Put the app's Node first on this galopin's PATH, if the app ships one. */
		apply(g: Galopin): void {
			const node = this.get();
			if (node) g.useNode(node.binDir);
		},
	};
}
