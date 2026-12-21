/**
 * The reviewer's context for a permission ask from an agent session on a user's computer
 * (ADR 0156, "Agent sessions on users' computers"). The pure parts are `context.ts` and `frame.ts`;
 * this module reads what they need and keeps to a time budget:
 *
 * - the newest messages of the session, with `session.sync` and a limit;
 * - the goal (the session's first user message), by paging back with `session.history` on a machine
 *   that has `historyPaging`, else from the whole snapshot; kept per session in an LRU in memory;
 * - which sender wrote each user message, from Cerea's own records (`code/messageOrigins.ts`);
 * - for a session the chat started or prompted, the words the user typed in that conversation.
 *
 * Only a message whose `clientMessageId` is recorded as `typed`, or `schedule`, is the user's. A
 * message sent by another session (`sentBy`), one with no recorded id, and the expanded text of a
 * slash command are never part 1. Prompts a model wrote go to part 2 with their writer. Tool outputs
 * are read for part 4 only, capped as the chat's are.
 *
 * Whatever cannot be built in time is left out; the frame says so. A build that gets nothing at all
 * returns `undefined`, and the review is then exactly the one that was sent before ADR 0156.
 */
import type { ObjectId } from "mongodb";
import type { ReviewContext } from "#lib/types/ChatToolReview.ts";
import type {
	HistoryPage,
	Message as WireMessage,
	Part,
	PermissionRequest,
	SyncResult,
} from "#lib/types/machineProtocol.ts";
import {
	buildReviewContext,
	type ModelPromptInput,
	type PriorCall,
	type UserMessageInput,
} from "./context";
import { capResult } from "./runHistory";

/** Everything the build may take, from the first request to the last read of the database. */
export const CONTEXT_BUDGET_MS = 3000;
/** Messages asked of `session.sync`: enough for the last few turns. */
export const RECENT_MESSAGES = 40;
const HISTORY_PAGE = 50;
const MAX_PAGES = 20;
/** Goals kept in memory, least recently used out first. */
export const GOAL_CACHE_SIZE = 300;

const GOAL_TEXT_CHARS = 16_000;
const MAX_MODEL_PROMPT_SOURCES = 3;

/** What a build reads of a machine; a real `MachineLink` has both. */
export interface ContextLink {
	sessionSync?(a: { sessionId: string; limit?: number }): Promise<SyncResult>;
	sessionHistory?(a: { sessionId: string; before: string; limit: number }): Promise<HistoryPage>;
}

export interface RecordedOrigin {
	origin: "typed" | "schedule" | "schedule-model" | "chat";
	writer?: "chat" | "agent";
	/** The chat behind a `chat` prompt. */
	conversationId?: ObjectId;
}

/** Cerea's own records, behind an interface so a spec can stand in for them. */
export interface ContextStore {
	/** The recorded origins among `ids` (`code/messageOrigins.ts`). */
	origins(
		userId: ObjectId,
		deviceId: string,
		sessionId: string,
		ids: string[]
	): Promise<Map<string, RecordedOrigin>>;
	/** The chat that started or last prompted the session, when one did. */
	chatOf(userId: ObjectId, deviceId: string, sessionId: string): Promise<ObjectId | null>;
	/** What the user typed in a conversation's current branch (part 1's `userMessagesOf`). */
	branchMessages(userId: ObjectId, conversationId: ObjectId): Promise<UserMessageInput[]>;
}

export interface MachineContextDeps {
	store: ContextStore;
	/** True when the machine's backend can page the transcript (`historyPaging`). */
	pagingCapable: (deviceId: string) => boolean;
	budgetMs: () => number;
}

/** One transcript message, reduced to what the build reads. */
interface Seen {
	id: string;
	role: "user" | "assistant";
	createdAt: string;
	clientMessageId?: string;
	sentBy: boolean;
	/** A user message's own text; for a slash command `/name arguments`, never the expanded text. */
	text: string;
	parts: Part[];
}

function normalise(entry: { message: WireMessage; parts: Part[] }): Seen {
	const { message, parts } = entry;
	const own = (parts ?? [])
		.filter((p): p is Extract<Part, { type: "text" }> => p.type === "text" && !p.synthetic)
		.map((p) => p.text)
		.join("\n");
	const text = message.command
		? `/${message.command.name} ${message.command.arguments ?? ""}`.trim()
		: own;
	return {
		id: message.id,
		role: message.role,
		createdAt: message.createdAt,
		...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
		sentBy: !!message.sentBy,
		text: message.role === "user" ? text : own,
		parts: parts ?? [],
	};
}

// -- the goal cache ------------------------------------------------------------------------------

const goals = new Map<string, Seen>();

function cacheGet(key: string): Seen | undefined {
	const hit = goals.get(key);
	if (hit) {
		goals.delete(key);
		goals.set(key, hit);
	}
	return hit;
}

function cachePut(key: string, goal: Seen): void {
	goals.delete(key);
	// The goal keeps no tool parts: only its text and ids are ever read again.
	goals.set(key, { ...goal, parts: [], text: goal.text.slice(0, GOAL_TEXT_CHARS) });
	while (goals.size > GOAL_CACHE_SIZE) {
		const oldest = goals.keys().next().value;
		if (oldest === undefined) break;
		goals.delete(oldest);
	}
}

export function _resetMachineContextCache(): void {
	goals.clear();
}
export function _goalCacheSize(): number {
	return goals.size;
}

// -- reading the machine -----------------------------------------------------------------------------

interface Gathered {
	/** The newest messages, oldest first; unset when `session.sync` failed or timed out. */
	recent?: Seen[];
	/** Older messages exist behind `recent`. */
	hasMore?: boolean;
	/** The session's first user message, once reached. */
	goal?: Seen;
	/** The session has no user message at all (the goal is known to be absent). */
	noGoal?: boolean;
}

async function gatherTranscript(
	link: ContextLink,
	deps: MachineContextDeps,
	deviceId: string,
	sessionId: string,
	out: Gathered
): Promise<void> {
	if (!link.sessionSync) throw new Error("no sync on this link");
	const paging = deps.pagingCapable(deviceId);
	const r = await link.sessionSync({ sessionId, ...(paging ? { limit: RECENT_MESSAGES } : {}) });
	if (!("snapshot" in r)) throw new Error("no snapshot");
	const snap = r.snapshot;
	const recent = (snap.messages ?? []).map(normalise);
	out.recent = recent;
	out.hasMore = snap.hasMore === true;
	const key = `${deviceId}:${sessionId}`;
	const cached = cacheGet(key);
	if (cached) {
		out.goal = cached;
		return;
	}
	const firstUser = recent.find((m) => m.role === "user");
	if (!out.hasMore || !paging) {
		// The window is the whole transcript.
		out.hasMore = false;
		if (firstUser) {
			out.goal = firstUser;
			cachePut(key, firstUser);
		} else out.noGoal = true;
		return;
	}
	if (!link.sessionHistory) return;
	// Back through the pages: the first user message of the oldest page is the goal.
	let before = snap.before;
	let candidate: Seen | undefined;
	for (let page = 0; before && page < MAX_PAGES; page++) {
		const h = await link.sessionHistory({ sessionId, before, limit: HISTORY_PAGE });
		const first = (h.messages ?? []).map(normalise).find((m) => m.role === "user");
		if (first) candidate = first;
		if (!h.hasMore) {
			if (candidate) {
				out.goal = candidate;
				cachePut(key, candidate);
			} else out.noGoal = true;
			return;
		}
		before = h.before ?? "";
	}
}

/** The reviewed call's message: its id, else the message holding a tool part with its call id. */
function reviewedMessage(recent: Seen[], request: PermissionRequest): Seen | undefined {
	return (
		(request.messageId ? recent.find((m) => m.id === request.messageId) : undefined) ??
		(request.callId
			? recent.find((m) => m.parts.some((p) => p.type === "tool" && p.callId === request.callId))
			: undefined)
	);
}

function priorCallsOf(recent: Seen[], request: PermissionRequest): PriorCall[] {
	const home = reviewedMessage(recent, request);
	const calls: PriorCall[] = [];
	for (const m of recent) {
		if (m.role !== "assistant") continue;
		for (const p of m.parts) {
			if (p.type !== "tool") continue;
			if (request.callId && p.callId === request.callId) continue;
			const done = p.status === "completed" || p.status === "error";
			calls.push({
				name: p.tool,
				args: p.input ?? {},
				result: done ? capResult(p.output ?? p.error ?? "") : "",
				// The rest of the reviewed call's own round that has not finished.
				...(home && m.id === home.id && !done ? { sameRound: true } : {}),
			});
		}
	}
	return calls;
}

/** The agent's own last words before the reviewed call, in the message that holds it. */
function explanationOf(recent: Seen[], request: PermissionRequest): string | undefined {
	const home = reviewedMessage(recent, request);
	if (!home) return undefined;
	let said: string | undefined;
	for (const p of home.parts) {
		if (p.type === "tool" && p.callId === request.callId) break;
		if (p.type === "text" && !p.synthetic && p.text.trim()) said = p.text;
	}
	return said;
}

// -- the user's words and the model's prompts ------------------------------------------------------------

const SCHEDULE_HEADER = /^\[Scheduled run of [^\n]*\]\n\n/;

function writerLabel(o: RecordedOrigin): string {
	if (o.origin === "chat") return "the chat assistant";
	return o.writer === "chat" ? "the chat assistant (schedule)" : "a coding agent (schedule)";
}

interface Split {
	user: UserMessageInput[];
	model: Array<ModelPromptInput & { at: string }>;
}

function splitMessages(messages: Seen[], origins: Map<string, RecordedOrigin>): Split {
	const user: UserMessageInput[] = [];
	const model: Split["model"] = [];
	for (const m of messages) {
		// Another session wrote it (`session_send`), or nothing vouches for it: not the user's.
		if (m.role !== "user" || m.sentBy || !m.clientMessageId || !m.text.trim()) continue;
		const o = origins.get(m.clientMessageId);
		if (!o) continue;
		if (o.origin === "typed") user.push({ text: m.text, origin: "typed", at: m.createdAt });
		else if (o.origin === "schedule") {
			user.push({ text: m.text.replace(SCHEDULE_HEADER, ""), origin: "schedule", at: m.createdAt });
		} else {
			model.push({
				writer: writerLabel(o),
				text: m.text.replace(SCHEDULE_HEADER, ""),
				at: m.createdAt,
			});
		}
	}
	return { user, model };
}

function byTime<T extends { at?: Date | string }>(items: T[]): T[] {
	const t = (x: T) => {
		const d = x.at instanceof Date ? x.at : x.at ? new Date(x.at) : null;
		return d && !Number.isNaN(d.getTime()) ? d.getTime() : 0;
	};
	return items
		.map((item, i) => ({ item, i }))
		.sort((a, b) => t(a.item) - t(b.item) || a.i - b.i)
		.map((x) => x.item);
}

// -- the build -----------------------------------------------------------------------------------

/** Resolves to `undefined` when `ms` pass first; the work goes on, its late results unread. */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
	work.catch(() => undefined);
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(undefined), Math.max(0, ms));
		(timer as { unref?: () => void }).unref?.();
		work.then(
			(v) => {
				clearTimeout(timer);
				resolve(v);
			},
			() => {
				clearTimeout(timer);
				resolve(undefined);
			}
		);
	});
}

export interface MachineContextArgs {
	userId: ObjectId;
	deviceId: string;
	sessionId: string;
	request: PermissionRequest;
	/** The reviewed call's own command and path (`targetsOf`), for part 4. */
	command?: string;
	path?: string;
	link: ContextLink;
	deps: MachineContextDeps;
}

export async function buildMachineContext(
	a: MachineContextArgs
): Promise<ReviewContext | undefined> {
	const deadline = Date.now() + a.deps.budgetMs();
	const left = () => deadline - Date.now();
	const got: Gathered = {};
	// A timeout and a failure both leave `got` as far as it got: what arrived in time is read.
	const transcript = within(gatherTranscript(a.link, a.deps, a.deviceId, a.sessionId, got), left());
	// The chat's own typed words are read at the same time: they need nothing from the machine.
	// `[]` is "no chat"; `undefined` is "could not be read".
	const chatWords = within(
		(async () => {
			const conversationId = await a.deps.store.chatOf(a.userId, a.deviceId, a.sessionId);
			return conversationId ? await a.deps.store.branchMessages(a.userId, conversationId) : [];
		})(),
		left()
	);
	const [, chat] = await Promise.all([transcript, chatWords]);
	// A snapshot copy: nothing that lands after the deadline is read.
	const recent = got.recent ? [...got.recent] : undefined;
	const goal = got.goal;

	const seen: Seen[] = [];
	if (goal && !recent?.some((m) => m.id === goal.id)) seen.push(goal);
	if (recent) seen.push(...recent);

	const ids = [
		...new Set(
			seen.flatMap((m) => (m.role === "user" && m.clientMessageId ? [m.clientMessageId] : []))
		),
	];
	const origins =
		ids.length > 0
			? await within(a.deps.store.origins(a.userId, a.deviceId, a.sessionId, ids), left())
			: new Map<string, RecordedOrigin>();

	// Without the origins nothing vouches for any message: part 1 is missing, and so is part 4, which
	// is checked against the user's words.
	const split = origins ? splitMessages(seen, origins) : undefined;
	const userMessages = split ? byTime([...(chat ?? []), ...split.user]) : [];
	const modelPrompts: ModelPromptInput[] = split
		? (split.model.length > MAX_MODEL_PROMPT_SOURCES
				? [split.model[0], ...split.model.slice(-(MAX_MODEL_PROMPT_SOURCES - 1))]
				: split.model
			).map(({ writer, text }) => ({ writer, text }))
		: [];

	const ctx = buildReviewContext({
		userMessages,
		...(recent ? { priorCalls: priorCallsOf(recent, a.request) } : {}),
		...(recent ? { agentExplanation: explanationOf(recent, a.request) } : {}),
		modelPrompts,
		reviewedArgs: {
			...(a.command ? { command: a.command } : {}),
			...(a.path ? { path: a.path } : {}),
		},
	});

	if (!split) {
		ctx.userWords = null;
		ctx.targets = null;
	} else if (ctx.userWords) {
		// What the reader should know part 1 does not hold.
		const notes: string[] = [];
		if (chat === undefined) notes.push("The chat's messages could not be read in time.");
		if (recent && !goal && !got.noGoal) {
			notes.push("The session's first message could not be read in time.");
		} else if (recent && goal && got.hasMore && !recent.some((m) => m.id === goal.id)) {
			notes.push("Messages between the first and the most recent shown were not read.");
		}
		if (notes.length) ctx.userWords += `\n${notes.map((n) => `[${n}]`).join("\n")}`;
	}
	if (!ctx.userWords && !ctx.targets && !ctx.agentDid && !ctx.modelPrompts) return undefined;
	return ctx;
}
