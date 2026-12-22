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
 * the same control on the same kind of page, or the same site or question, never anything that
 * spends money, and nothing is stored.
 */

import type { BrowserAction, SnapshotElement } from "./contract";
import { nameMeansSpending, normalizeKey, normalizeName, type Classification } from "./classifier";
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

/** Words (path, hash, query or host) that mean a page where money is spent. */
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

/** Payment services, as a label of a host name. */
const PAYMENT_PROVIDERS: ReadonlySet<string> = new Set([
	"paypal",
	"stripe",
	"klarna",
	"adyen",
	"braintreegateway",
	"braintreepayments",
	"satispay",
	"nexi",
	"mollie",
	"sumup",
	"squareup",
	"worldpay",
	"paddle",
	"gocardless",
	"revolut",
	"wise",
	"payoneer",
	"skrill",
	"venmo",
	"razorpay",
	"alipay",
	"twint",
	"mercadopago",
	"payu",
	"paytm",
	"2checkout",
]);

/**
 * Words beyond `nameMeansSpending` that speak of money. They only withdraw "Allow again in this
 * task": none of them makes a control ask that would otherwise run.
 */
const MONEY_WORDS: ReadonlySet<string> = new Set([
	"payment",
	"payments",
	"pagamento",
	"pagamenti",
	"pago",
	"pagos",
	"paiement",
	"paiements",
	"zahlung",
	"zahlungen",
	"money",
	"denaro",
	"soldi",
	"dinero",
	"argent",
	"geld",
	"bid",
	"bids",
	"upgrade",
	"renew",
	"renewal",
	"tip",
	"tips",
	"deposit",
	"deposits",
	"withdraw",
	"withdrawal",
	"invest",
	"investment",
	"wire",
	"bonifico",
	"donation",
	"donations",
	"purchases",
	"purchasing",
	"abonner",
	"abonnez",
	"abonne",
	"suscribir",
	"suscribirse",
	"suscribirme",
	"suscribete",
	"abonnieren",
	"abonniere",
]);

const CURRENCY_CODES =
	"EUR|USD|GBP|CHF|JPY|CNY|CAD|AUD|NZD|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|TRY|INR|BRL|MXN|ZAR|HKD|SGD|KRW|AED|SAR|ILS|RUB|BTC|ETH";

/** An amount with a currency code, on either side. */
const AMOUNT = new RegExp(
	`(?<![a-z])(?:${CURRENCY_CODES})\\s?\\d|\\d\\s?(?:${CURRENCY_CODES})(?![a-z])`,
	"i"
);

/** `newPayment` reads as two words. */
const splitCamel = (text: string) => text.replace(/([a-z])([A-Z])/g, "$1 $2");

const lettersOf = (text: string) =>
	normalizeName(splitCamel(text))
		.split(/[^a-z]+/)
		.filter(Boolean);

/** Whether a name, hint, form label or question speaks of money. */
export function mentionsMoney(text: string): boolean {
	if (/\p{Sc}/u.test(text) || AMOUNT.test(text)) return true;
	return nameMeansSpending(splitCamel(text)) || lettersOf(text).some((w) => MONEY_WORDS.has(w));
}

/** Whether the address is a checkout, payment or cart page, or a payment service. */
function isMoneyPage(address: string, base?: string): boolean {
	let url: URL;
	try {
		url = new URL(address, base);
	} catch {
		return false;
	}
	const labels = url.hostname.split(".");
	if (labels.some((label) => PAYMENT_PROVIDERS.has(label))) return true;
	const parts = [
		...labels,
		...url.pathname.split("/"),
		...url.hash.slice(1).split("/"),
		...url.searchParams.values(),
	];
	return parts.some((part) => {
		const words = lettersOf(part);
		return words.join("") === "checkout" || words.some((word) => MONEY_PAGES.has(word));
	});
}

/** A path segment that names one item rather than a kind of page: a number, an id or a date. */
const ITEM_SEGMENT = [
	/^\d+$/,
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
	/^(?=[a-f]*\d)[0-9a-f]{8,}$/i,
	/^\d{4}-\d{1,2}(-\d{1,2})?(T[\d:.+-]*Z?)?$/,
	/^\d{1,2}[-.]\d{1,2}[-.]\d{4}$/,
];

const normalPath = (path: string) =>
	"/" +
	path
		.split("/")
		.filter(Boolean)
		.map((segment) => (ITEM_SEGMENT.some((re) => re.test(segment)) ? ":id" : segment))
		.join("/");

/**
 * An address as a kind of page: the path (and a hash route's path) with item segments replaced,
 * without query or anchor. `/entries/12/edit` and `/entries/13/edit` are one kind.
 */
export function pageKind(address: string, base?: string): string {
	let url: URL;
	try {
		url = new URL(address, base);
	} catch {
		return "";
	}
	const hash = url.hash.slice(1);
	const route = hash.startsWith("!") || hash.includes("/") ? hash.replace(/^!/, "") : "";
	return normalPath(url.pathname) + (route ? `#${normalPath(route.split("?")[0])}` : "");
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
 * The key "Allow again in this task" is held under, or undefined when it is not offered. A click:
 * the same control (role, name, form) on the same kind of page (`pageKind`) of the same site,
 * going to the same kind of place; it holds no ref and no item id, so the same button for another
 * item matches. It is judged from the element's own document, and only in the tab's top frame. A
 * navigation: the same origin, from the same origin. A dialog: the same question on the same
 * origin. Uploads, drags, scripts, key presses, typing with Enter, the user's tabs, elements that
 * could not be read and anything about money always ask again.
 */
export function taskKey(ask: TaskAsk): string | undefined {
	const { action, classification, element, dialog, pageUrl } = ask;
	const { reason, targetHost } = classification;
	if (classification.class !== "commit" || isMoneyPage(pageUrl)) return undefined;
	const origin = scopeOrigin(pageUrl);
	if (dialog) {
		if (reason !== "dialog" || !origin || !dialog.message.trim()) return undefined;
		if (mentionsMoney(dialog.message)) return undefined;
		return JSON.stringify([origin, "dialog", dialog.kind, dialog.message]);
	}
	if (action?.type === "navigate") {
		if (reason !== "new-domain" || !targetHost || isMoneyPage(action.url, pageUrl))
			return undefined;
		let target: string;
		try {
			target = new URL(action.url, pageUrl).origin;
		} catch {
			return undefined;
		}
		return JSON.stringify([origin ?? "blank", action.type, reason, target]);
	}
	if (action?.type !== "click" || !reason || !TASK_CLICK_REASONS.has(reason)) return undefined;
	if (!element || element.metaUnknown) return undefined;
	// The element's own document: unknown, a frame's, or another origin's asks every time.
	const { documentUrl, topFrame } = element;
	if (!documentUrl || topFrame !== true || !origin || scopeOrigin(documentUrl) !== origin) {
		return undefined;
	}
	if (isMoneyPage(documentUrl)) return undefined;
	const name = plainName(element.name) || plainName(element.hint);
	if (!name) return undefined;
	if ([element.name, element.hint, element.formLabel].some((t) => mentionsMoney(t ?? ""))) {
		return undefined;
	}
	const link = element.hrefUrl || element.href;
	if (link && isMoneyPage(link, documentUrl)) return undefined;
	if (element.form && !element.formActionUrl) return undefined;
	if (element.formActionUrl && isMoneyPage(element.formActionUrl)) return undefined;
	let linkHost = "";
	if (link) {
		try {
			linkHost = new URL(link, documentUrl).host;
		} catch {
			return undefined;
		}
	}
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
		pageKind(documentUrl),
		element.formActionUrl ? pageKind(element.formActionUrl) : "",
		linkHost,
		link ? pageKind(link, documentUrl) : "",
	]);
}
