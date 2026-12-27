/**
 * The chat (or agent session) the user was last on, so that Settings, Resources and
 * Administration can always offer the way back to it, however deep the user went since.
 *
 * Kept per tab in `sessionStorage`, so a reload inside the settings keeps it.
 */
import { browser } from "$app/env";
import { base } from "#lib/utils/base.ts";

const KEY = "cerea:last-chat";

export type LastChat = {
	/** An address inside the app, base path included. */
	href: string;
	kind: "chat" | "session";
};

const home = (): LastChat => ({ href: `${base}/`, kind: "chat" });

/** What the address is a way back to, or null when it is neither a chat nor an agent session. */
export function chatAddress(url: URL): LastChat | null {
	const path = url.pathname.slice(base.length) || "/";
	if (path === "/") return home();
	if (/^\/conversation\/[^/]+\/?$/.test(path)) return { href: url.pathname, kind: "chat" };
	if (/^\/code\/?$/.test(path) && url.searchParams.has("agent")) {
		return { href: url.pathname + url.search, kind: "session" };
	}
	return null;
}

function stored(): LastChat {
	try {
		const raw = sessionStorage.getItem(KEY);
		const url = raw ? new URL(raw, location.origin) : null;
		// Only ever an address of this app: the stored text is not trusted to be one.
		if (url?.origin === location.origin) return chatAddress(url) ?? home();
	} catch {
		// Storage can be blocked: the way back is then a new chat.
	}
	return home();
}

let last = $state<LastChat | null>(null);

export const lastChat = {
	get current(): LastChat {
		return last ?? home();
	},
	/** Once in the browser, before the first `visit`: what this tab remembered before a reload. */
	restore() {
		if (browser) last = stored();
	},
	visit(url: URL) {
		const address = chatAddress(url);
		if (address) this.set(address);
	},
	/** The chat is gone: the way back must not lead to it. */
	forget(conversationId: string) {
		if (this.current.href.endsWith(`/conversation/${conversationId}`)) this.set(home());
	},
	set(address: LastChat) {
		last = address;
		try {
			sessionStorage.setItem(KEY, address.href);
		} catch {
			// As above.
		}
	},
};
