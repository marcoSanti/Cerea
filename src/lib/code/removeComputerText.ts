/**
 * What removing a paired computer ends, for the question asked before it: the same words in
 * Computers and in Resources > Connectors.
 */
import { m } from "#lib/paraglide/messages.js";

export function removeComputerText(computer: {
	connectorsOnly: boolean;
	/** The Cerea desktop app runs it: offline then only means that the app is closed. */
	desktopApp: boolean;
}): string {
	const { connectorsOnly, desktopApp } = computer;
	return [
		...(desktopApp ? [m["code.nav.remove_is_app"]()] : []),
		connectorsOnly ? m["code.nav.remove_ends_connectors"]() : m["code.nav.remove_ends_agents"](),
		desktopApp ? m["code.nav.remove_again_app"]() : m["code.nav.remove_again"](),
		m["code.nav.remove_lost"](),
	].join(" ");
}
