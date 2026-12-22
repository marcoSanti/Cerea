/**
 * "Allow on this site for this chat" (ADR 0116 §4): which asks may be allowed for a whole site,
 * and the key one allowance is stored under.
 *
 * Only the asks that are about not knowing what a control does qualify: a button whose name the
 * browser cannot read, a key it does not know. A hard commit (submitting a form, a named pay, buy,
 * order, send, delete, remove, confirm, publish or sign control, a download, a new domain, a tab
 * of the user's, a page that is not a web page) is never allowed for a whole site. Pasting is left
 * out too, as it puts the user's clipboard into the page.
 *
 * Some of those can be allowed again until the task ends (`taskKey`, "Allow again in this task"):
 * the very same thing only, never anything that spends money, and nothing is stored.
 */

import type { BrowserAction, SnapshotElement } from "./contract";
import { nameMeansSpending, normalizeKey, type Classification } from "./classifier";
import { sanitizeText } from "./sanitize";

const MODIFIER_NAMES: Record<string, string> = {
	control: "control",
	ctrl: "control",
	alt: "alt",
	option: "alt",
	shift: "shift",
	meta: "meta",
	cmd: "meta",
	command: "meta",
	mod: "mod",
	controlormeta: "mod",
};

/** A key as one canonical chord (sorted, lower-case modifiers and the key), or undefined when it is not one. */
function chordOf(raw: string): string | undefined {
	const plus = raw.endsWith("++") || raw === "+";
	const parts = plus ? [...(raw === "+" ? [] : raw.slice(0, -2).split("+")), "+"] : raw.split("+");
	const last = parts.at(-1) ?? "";
	const names: string[] = [];
	for (const m of parts.slice(0, -1)) {
		const name = MODIFIER_NAMES[m.trim().toLowerCase()];
		if (!name) return undefined;
		names.push(name);
	}
	const key = last.toLowerCase();
	if (!key.trim() || ["enter", "return", "numpadenter", "space", "spacebar"].includes(key)) {
		return undefined;
	}
	return [...new Set(names)].sort().concat(key).join("+");
}

/**
 * The Playwright gate's one extra allowance (ADR 0144): the user may allow the model's own
 * scripts (`browser_evaluate`) for this chat, on any site (one card per chat at most). Stored
 * under `SCRIPT_CHAT_ALLOWANCE`, in the same per-conversation record as the site allowances. The
 * site deny list is checked first and still refuses.
 */
export const SCRIPT_SCOPE_KEY = "script";
export const SCRIPT_CHAT_ALLOWANCE = "*|script";

/** The allowance key for an ask, or undefined when only "Allow this action" is offered. */
export function scopeKey(
	action: BrowserAction,
	classification: Classification,
	_element?: SnapshotElement
): string | undefined {
	if (classification.class !== "commit") return undefined;
	if (action.type === "press" && classification.reason === "unknown-element") {
		const { kind } = normalizeKey(action.key);
		// Enter or Space with nothing named acts on whatever has focus: it may submit. Only a key
		// the browser does not know qualifies.
		if (kind !== "unknown") return undefined;
		const chord = chordOf(action.key);
		if (!chord) return undefined;
		// Paste would put the user's clipboard into the page.
		if (/(^|\+)(v|insert)$/.test(chord)) return undefined;
		return `press:${chord}`;
	}
	return undefined;
}

/** The origin an allowance is for; undefined for a page that is not on the web. */
export function scopeOrigin(url: string): string | undefined {
	try {
		const u = new URL(url);
		return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
	} catch {
		return undefined;
	}
}

/** Path segments that mean a page where money is spent. */
const MONEY_PAGES: ReadonlySet<string> = new Set([
	"checkout",
	"pay",
	"payment",
	"payments",
	"cart",
	"basket",
	"carrello",
	"cassa",
	"pagamento",
	"pagamenti",
	"carrito",
	"pago",
	"panier",
	"paiement",
	"warenkorb",
	"kasse",
	"zahlung",
]);

/** Whether the address is a checkout, payment or cart page (its path, a hash route included). */
function isMoneyPage(address: string, base?: string): boolean {
	let url: URL;
	try {
		url = new URL(address, base);
	} catch {
		return false;
	}
	return `${url.pathname}/${url.hash.slice(1)}`.split("/").some((segment) => {
		const words = segment
			.replace(/([a-z])([A-Z])/g, "$1 $2")
			.toLowerCase()
			.split(/[^a-z]+/);
		return words.join("") === "checkout" || words.some((word) => MONEY_PAGES.has(word));
	});
}

const plainName = (text: string | undefined) =>
	sanitizeText(text ?? "")
		.trim()
		.toLowerCase();

const TASK_CLICK_REASONS: ReadonlySet<string> = new Set([
	"submit",
	"verb",
	"download",
	"new-domain",
]);

/** An ask as `taskKey` reads it. */
export interface TaskAsk {
	/** The page it is asked on. */
	pageUrl: string;
	action?: BrowserAction;
	classification: { class: Classification["class"]; reason?: string; targetHost?: string };
	element?: SnapshotElement;
	/** The page's open dialog, when the ask is to accept it with nothing typed into it. */
	dialog?: { kind: string; message: string };
}

/**
 * The key "Allow again in this task" is held under, or undefined when it is not offered. Exact:
 * the same site, the same kind of thing and, for a click, the same control. It holds neither the
 * ref nor the page's path, so the same button on another row or page of the site matches. Uploads,
 * drags, scripts, key presses, typing with Enter, the user's tabs, elements that could not be read
 * and anything that spends money always ask again.
 */
export function taskKey(ask: TaskAsk): string | undefined {
	const { action, classification, element, dialog, pageUrl } = ask;
	const { reason, targetHost } = classification;
	if (classification.class !== "commit" || isMoneyPage(pageUrl)) return undefined;
	const origin = scopeOrigin(pageUrl);
	if (dialog) {
		if (reason !== "dialog" || !origin || !dialog.message.trim()) return undefined;
		if (nameMeansSpending(dialog.message)) return undefined;
		return JSON.stringify([origin, "dialog", dialog.kind, dialog.message]);
	}
	if (action?.type === "navigate") {
		if (reason !== "new-domain" || !targetHost || isMoneyPage(action.url, pageUrl))
			return undefined;
		return JSON.stringify([origin ?? "blank", action.type, reason, targetHost]);
	}
	if (action?.type !== "click" || !reason || !TASK_CLICK_REASONS.has(reason)) return undefined;
	if (!origin || !element || element.metaUnknown) return undefined;
	const name = plainName(element.name) || plainName(element.hint);
	if (!name) return undefined;
	if ([element.name, element.hint, element.formLabel].some((t) => nameMeansSpending(t ?? ""))) {
		return undefined;
	}
	if (element.href && isMoneyPage(element.href, pageUrl)) return undefined;
	return JSON.stringify([
		origin,
		action.type,
		reason,
		targetHost ?? "",
		element.role,
		name,
		element.formLabel ?? "",
		element.formMethod ?? "",
		element.formActionHost ?? "",
		element.download === true,
	]);
}
