/**
 * What removing a paired computer ends, for the question asked before it: the same words in
 * Computers and in Resources > Local connectors.
 */
import { m } from "#lib/paraglide/messages.js";

export function removeComputerText(computer: {
	/** `off`: switched off for agents, so its sessions were kept for when they are on again. */
	agents: "on" | "off" | "never";
	/** The user may use what it offers to chats. */
	connectors: boolean;
	/** The Cerea desktop app runs it: offline then usually only means that the app is not running. */
	desktopApp: boolean;
}): string {
	const { agents, connectors, desktopApp } = computer;
	return [
		...(desktopApp ? [m["code.nav.remove_is_app"]()] : []),
		...(agents === "on" ? [m["code.nav.remove_ends_agents"]()] : []),
		...(agents === "off" ? [m["code.nav.remove_ends_kept_sessions"]()] : []),
		...(connectors ? [m["code.nav.remove_ends_connectors"]()] : []),
		desktopApp ? m["code.nav.remove_again_app"]() : m["code.nav.remove_again"](),
		m["code.nav.remove_lost"](),
	].join(" ");
}
