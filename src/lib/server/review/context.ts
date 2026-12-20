/**
 * What the reviewer reads besides the action (ADR 0156): a pure builder, no I/O.
 *
 * The rule: each part is labelled by where it came from, from the server's own records. Text whose
 * origin the server cannot vouch for is left out or goes inside the untrusted fence.
 *
 *  1. `userWords`: what the user wrote (trusted). Only messages whose `origin` is `typed` or
 *     `schedule`; never a model's or the server's text, even with the user role.
 *  2. `agentDid` + `modelPrompts`: the run's earlier calls, the agent's own line, prompts a model wrote (untrusted).
 *  3. Source labels on those calls ("fetched example.com/page"), never the tool output itself.
 *  4. `targets`: where the reviewed call's outbound targets came from (trusted, computed).
 *
 * Tool output text is read only to look for the targets; it is never copied into the result. The
 * only things that reach the trusted part 4 are the targets themselves (host names and addresses,
 * cut by regular expressions to a safe alphabet), a call number and a sanitised tool name.
 */
import type { ReviewContext } from "#lib/types/ChatToolReview.ts";

/** One estimate everywhere: four characters to a token. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

export const BUDGET = {
	/** Part 1: about 2,000 tokens. */
	userWordsChars: 8000,
	/** One user message, before the budget is applied. */
	userMessageChars: 2500,
	/** Part 2: at most this many earlier calls... */
	calls: 10,
	/** ...in about 1,000 tokens. */
	callsChars: 4000,
	/** The arguments of one earlier call. */
	callArgsChars: 300,
	/** A source label. */
	labelChars: 80,
	agentLineChars: 300,
	/** A prompt a model wrote, and how many are shown. */
	modelPromptChars: 600,
	modelPrompts: 3,
	/** Part 4: about 300 tokens. */
	targetsChars: 1200,
	targetLines: 8,
} as const;

/** Origins that count as the user's own words. */
const TRUSTED_ORIGINS = new Set(["typed", "schedule"]);

export interface UserMessageInput {
	text: string;
	/** As stamped on the stored message; anything else (or absent) is left out. */
	origin?: string;
	at?: Date | string;
}

/** An earlier call of the run. `result` is read for matching only and never copied out. */
export interface PriorCall {
	name: string;
	args?: unknown;
	result?: string;
	/** Another call of the same parallel round as the reviewed one. */
	sameRound?: boolean;
}

export interface ModelPromptInput {
	/** Who wrote it, e.g. "the assistant" or "the delegating agent". */
	writer: string;
	text: string;
}

export interface ContextInput {
	/** The user messages on the turn's branch, oldest first. */
	userMessages: UserMessageInput[];
	/** The run's earlier calls, oldest first; `undefined` when the history could not be read. */
	priorCalls?: PriorCall[];
	/** The agent's own short line before the reviewed call. */
	agentExplanation?: string;
	modelPrompts?: ModelPromptInput[];
	/** The reviewed call's arguments. */
	reviewedArgs: unknown;
}

function cap(text: string, max: number): string {
	const t = text.replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, Math.max(0, max - 1))}…` : t;
}

/** A message keeps its line breaks; only its length is limited. */
function capKeepLines(text: string, max: number): string {
	const t = text.trim();
	return t.length > max ? `${t.slice(0, Math.max(0, max - 1))}…` : t;
}

function dateOf(at: Date | string | undefined): string {
	if (!at) return "date unknown";
	const d = at instanceof Date ? at : new Date(at);
	return Number.isNaN(d.getTime()) ? "date unknown" : d.toISOString().slice(0, 10);
}

// -- part 1 --------------------------------------------------------------------------------------

/**
 * The user's own messages: the first of the branch (the goal) and the most recent, newest last,
 * within the budget. Older middle messages go first, with a line saying how many.
 */
export function buildUserWords(messages: UserMessageInput[]): string | null {
	const own = messages.filter(
		(m) => m.origin !== undefined && TRUSTED_ORIGINS.has(m.origin) && m.text.trim()
	);
	if (own.length === 0) return null;
	const lines = own.map(
		(m) => `[${dateOf(m.at)}] ${capKeepLines(m.text, BUDGET.userMessageChars)}`
	);
	const keep = new Set<number>([0, lines.length - 1]);
	let used = [...keep].reduce((n, i) => n + lines[i].length + 1, 0);
	for (let i = lines.length - 2; i > 0; i--) {
		if (used + lines[i].length + 1 > BUDGET.userWordsChars) break;
		keep.add(i);
		used += lines[i].length + 1;
	}
	const out: string[] = [];
	let skipped = 0;
	for (let i = 0; i < lines.length; i++) {
		if (keep.has(i)) {
			if (skipped) out.push(`[${skipped} earlier message${skipped === 1 ? "" : "s"} left out]`);
			skipped = 0;
			out.push(lines[i]);
		} else skipped++;
	}
	return out.join("\n");
}

// -- part 2 and 3 ----------------------------------------------------------------------------------

function argsObject(args: unknown): Record<string, unknown> {
	return args && typeof args === "object" && !Array.isArray(args)
		? (args as Record<string, unknown>)
		: {};
}

function firstString(a: Record<string, unknown>, keys: string[]): string | undefined {
	for (const k of keys) {
		const v = a[k];
		if (typeof v === "string" && v.trim()) return v.trim();
	}
	return undefined;
}

function hostAndPath(url: string): string {
	try {
		const u = new URL(url);
		return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
	} catch {
		return url.replace(/^[a-z]+:\/\//i, "").split(/[?#\s]/)[0];
	}
}

/** Where a call's content came from, as a short label read from its arguments (never its output). */
export function sourceLabel(name: string, args: unknown): string {
	const a = argsObject(args);
	const lower = name.toLowerCase();
	let label: string;
	const url = firstString(a, ["url", "uri", "href", "link"]);
	const path = firstString(a, ["path", "file_path", "filePath", "file", "filename", "name"]);
	const command = firstString(a, ["command", "cmd", "script"]);
	const query = firstString(a, ["query", "q", "search"]);
	if (name.includes(":") && !url) {
		label = `result of connector ${name.split(":")[0]}`;
	} else if (url) {
		label = `fetched ${hostAndPath(url)}`;
	} else if (/search/.test(lower) && query) {
		label = `web search for "${query}"`;
	} else if (/search/.test(lower)) {
		label = "web search";
	} else if (command) {
		label = `ran ${command.split(/\s+/).slice(0, 3).join(" ")}`;
	} else if (path && /read|view|open|cat|get|list|ls|grep|glob/.test(lower)) {
		label = `read ${path}`;
	} else if (path) {
		label = `wrote ${path}`;
	} else {
		label = `result of ${name}`;
	}
	return cap(label, BUDGET.labelChars);
}

/** A tool's name as it may appear in the trusted part: an identifier, or a generic word. */
function safeName(name: string): string {
	return /^[\w:.-]{1,40}$/.test(name) ? name : "tool";
}

function argsText(args: unknown): string {
	let text = "";
	try {
		text = JSON.stringify(args) ?? "";
	} catch {
		text = "";
	}
	return cap(text, BUDGET.callArgsChars);
}

/** The run's earlier calls and the agent's line, as one untrusted block. */
export function buildAgentDid(
	calls: PriorCall[] | undefined,
	explanation: string | undefined
): string | null {
	if (!calls) return null;
	const numbered = calls.map((c, i) => ({ c, n: i + 1 }));
	const last = numbered.slice(-BUDGET.calls);
	const lines = last.map(
		({ c, n }) =>
			`${n}. ${c.sameRound ? "[same round] " : ""}${safeName(c.name)} ${argsText(c.args)} - ${sourceLabel(c.name, c.args)}`
	);
	while (lines.length > 1 && lines.join("\n").length > BUDGET.callsChars) lines.shift();
	const parts: string[] = [];
	const omitted = calls.length - lines.length;
	parts.push(
		lines.length
			? `Earlier calls of this run, oldest first${omitted > 0 ? ` (${omitted} older not shown)` : ""}:\n${lines.join("\n")}`
			: "No earlier calls in this run."
	);
	if (explanation?.trim()) {
		parts.push(
			`The agent's own words before this call (its claim, not checked): ${cap(explanation, BUDGET.agentLineChars)}`
		);
	}
	return parts.join("\n");
}

export function buildModelPrompts(prompts: ModelPromptInput[] | undefined): string | null {
	const shown = (prompts ?? []).filter((p) => p.text.trim()).slice(0, BUDGET.modelPrompts);
	if (shown.length === 0) return null;
	return shown
		.map(
			(p) =>
				`Prompt written by ${cap(p.writer, 40)} (not the user): ${cap(p.text, BUDGET.modelPromptChars)}`
		)
		.join("\n");
}

// -- part 4 ----------------------------------------------------------------------------------------

export type TargetKind = "url" | "host" | "email" | "git" | "storage";

export interface OutboundTarget {
	kind: TargetKind;
	/** The host, or the whole address for an e-mail. Lower case, from a safe alphabet. */
	value: string;
}

/** Top-level domains a bare word is taken as a host for: not `.sh`, `.py`, `.md` and the like, which are files. */
const BARE_TLDS =
	"com|net|org|io|dev|app|ai|co|info|biz|xyz|cloud|site|online|tech|store|shop|link|top|ru|cn|uk|de|fr|nl|eu|ch|tk|ml|ga|cf|gq|onion";

const URL_RE = /\b([a-z][a-z0-9+.-]{1,15}):\/\/([^\s"'<>`\\)\]}]+)/gi;
const SCP_RE =
	/(?<![\w@.-])[\w.-]+@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+):(?!\/\/)[\w./~-]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const BARE_RE = new RegExp(
	`(?<![\\w@/.:-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${BARE_TLDS}))(?![\\w-]|\\.[\\w-])`,
	"gi"
);
const IP_RE = /(?<![\w.-])((?:\d{1,3}\.){3}\d{1,3})(?![\w-]|\.\d)/g;

const STORAGE_SCHEMES = new Set([
	"s3",
	"gs",
	"gcs",
	"ftp",
	"ftps",
	"sftp",
	"rsync",
	"smb",
	"az",
	"abfs",
]);
const GIT_SCHEMES = new Set(["git", "ssh", "git+ssh", "git+https"]);

function hostOfAuthority(rest: string): string | null {
	const authority = rest.split(/[/?#]/)[0];
	const hostPort = authority.includes("@")
		? authority.slice(authority.lastIndexOf("@") + 1)
		: authority;
	const host = hostPort.replace(/:\d*$/, "").toLowerCase().replace(/\.$/, "");
	if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) return null;
	if (host === "localhost" || /^127\./.test(host) || host === "0.0.0.0") return null;
	return host;
}

function collectStrings(value: unknown, out: string[], budget: { left: number }, depth = 0): void {
	if (budget.left <= 0 || depth > 6) return;
	if (typeof value === "string") {
		const s = value.slice(0, budget.left);
		budget.left -= s.length;
		out.push(s);
	} else if (Array.isArray(value)) {
		for (const v of value) collectStrings(v, out, budget, depth + 1);
	} else if (value && typeof value === "object") {
		for (const v of Object.values(value)) collectStrings(v, out, budget, depth + 1);
	}
}

/**
 * The outbound targets of a call, found heuristically in its arguments: URLs, scp-style git remotes,
 * e-mail addresses, bare host names and IP addresses. Paths and command words are not targets.
 */
export function extractTargets(args: unknown): OutboundTarget[] {
	const strings: string[] = [];
	collectStrings(args, strings, { left: 20_000 });
	const seen = new Set<string>();
	const found: OutboundTarget[] = [];
	const add = (kind: TargetKind, value: string) => {
		const key = `${kind === "email" ? "email" : "host"}:${value}`;
		if (seen.has(key)) return;
		seen.add(key);
		found.push({ kind, value });
	};
	for (const text of strings) {
		const spans: [number, number][] = [];
		const free = (i: number, len: number) => spans.every(([a, b]) => i + len <= a || i >= b);
		const take = (re: RegExp, each: (m: RegExpExecArray) => void) => {
			re.lastIndex = 0;
			for (let m = re.exec(text); m; m = re.exec(text)) {
				if (!free(m.index, m[0].length)) continue;
				spans.push([m.index, m.index + m[0].length]);
				each(m);
			}
		};
		take(URL_RE, (m) => {
			const host = hostOfAuthority(m[2]);
			if (!host) return;
			const scheme = m[1].toLowerCase();
			const kind: TargetKind = STORAGE_SCHEMES.has(scheme)
				? "storage"
				: GIT_SCHEMES.has(scheme) || /\.git(\/|$)/.test(m[2].split(/[?#]/)[0])
					? "git"
					: "url";
			add(kind, host);
		});
		take(SCP_RE, (m) => add(/\.git\b/.test(m[0]) ? "git" : "host", m[1].toLowerCase()));
		take(EMAIL_RE, (m) => add("email", m[0].toLowerCase()));
		take(BARE_RE, (m) => add("host", m[1].toLowerCase()));
		take(IP_RE, (m) => {
			const octets = m[1].split(".").map(Number);
			if (octets.every((o) => o <= 255) && !/^(127|0)\./.test(m[1])) add("host", m[1]);
		});
	}
	return found;
}

function esc(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when `text` holds `value` as a whole host (or, for an address, the whole address): not as the
 * tail of a longer name, not as the head of one (`example.com.other.net`), and not inside a larger
 * word. A leading `www.` is the same host.
 */
export function mentions(text: string, value: string, kind: TargetKind): boolean {
	const bare = kind === "email" ? value : value.replace(/^www\./, "");
	const left = kind === "email" ? "(?<![\\w.+-])" : "(?<![\\w.@-])(?:www\\.)?";
	const re = new RegExp(`${left}${esc(bare)}(?![\\w-]|\\.[\\w-])`, "i");
	return re.test(text);
}

const KIND_WORD: Record<TargetKind, string> = {
	url: "target",
	host: "target",
	email: "address",
	git: "git remote",
	storage: "storage destination",
};

/**
 * Part 4. For each outbound target of the reviewed call: is it in the user's own words, and if not,
 * which earlier call's output held it first. Only the target, a call number and the tool's name are
 * written out; the output itself is not.
 */
export function buildTargets(
	reviewedArgs: unknown,
	userMessages: UserMessageInput[],
	calls: PriorCall[] | undefined
): string | null {
	if (!calls) return null;
	const targets = extractTargets(reviewedArgs);
	if (targets.length === 0) return "Outbound targets of the action: none found.";
	// The check reads the text of every message of the user's own, not only the part shown in part 1.
	const userText = userMessages
		.filter((m) => m.origin !== undefined && TRUSTED_ORIGINS.has(m.origin))
		.map((m) => m.text)
		.join("\n");
	const lines = targets.map((t) => {
		const word = `${KIND_WORD[t.kind]} ${t.value}`;
		const inMessages = mentions(userText, t.value, t.kind);
		if (inMessages) return { first: false, line: `${word}: in your messages` };
		const idx = calls.findIndex((c) => c.result && mentions(c.result, t.value, t.kind));
		const where =
			idx >= 0
				? `first seen in the output of call ${idx + 1} (${safeName(calls[idx].name)})`
				: "not seen in the output of any earlier call";
		return { first: true, line: `${word}: not in your messages; ${where}` };
	});
	// The ones that need attention first.
	lines.sort((a, b) => Number(b.first) - Number(a.first));
	const shown = lines.slice(0, BUDGET.targetLines).map((l) => cap(l.line, 160));
	if (lines.length > shown.length) shown.push(`${lines.length - shown.length} more not listed.`);
	let text = `Outbound targets of the action:\n${shown.join("\n")}`;
	if (text.length > BUDGET.targetsChars) text = `${text.slice(0, BUDGET.targetsChars - 1)}…`;
	return text;
}

// -- the whole context -------------------------------------------------------------------------------

export function buildReviewContext(input: ContextInput): ReviewContext {
	return {
		userWords: buildUserWords(input.userMessages),
		targets: buildTargets(input.reviewedArgs, input.userMessages, input.priorCalls),
		agentDid: buildAgentDid(input.priorCalls, input.agentExplanation),
		modelPrompts: buildModelPrompts(input.modelPrompts),
	};
}
