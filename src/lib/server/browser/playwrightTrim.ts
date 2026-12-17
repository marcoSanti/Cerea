/**
 * Context control for the managed Playwright server's page text (ADR 0144 section 5).
 *
 * `browser_snapshot` returns the whole accessibility tree inline (5k tokens on a form page, 200k on
 * a long article) and `browser_find` can return tens of thousands. Every round re-sends them, so a
 * few page reads exhaust the turn's token budget, and one result can exceed a model's window.
 *
 * Two rules, both applied to the request the model reads and never to what is stored, shown, parsed
 * for downloads or fed to the gate's ref cache (those read the untrimmed result):
 *
 *  - Old page text goes: only the latest page text stays; an older snapshot/find block becomes a
 *    one-line note. Diffs, events, download lines and the rest of the result stay verbatim.
 *  - A single page text over `PAGE_TEXT_CAP_CHARS` is cut at a line boundary with a note on how to
 *    narrow the read.
 *
 * The function is pure and depends only on the messages: a turn that is replayed from stored
 * messages gets the same request prefix the earlier rounds sent. Old text is trimmed in steps of
 * two (see `trimmedCount`) so the prefix changes every second page read, not every round.
 */
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { isPlaywrightConfig } from "./playwrightHints";

/** About 24k tokens at four characters each. A constant, not a setting. */
export const PAGE_TEXT_CAP_CHARS = 96_000;

/** What an older page text becomes. */
export const OLD_PAGE_TEXT_NOTE =
	"[older page snapshot removed; take a new browser_snapshot if needed]";

const SNAPSHOT_HEADING = /^### Snapshot(?: r\d+)?[ \t]*$/;
const FIND_TOOL = "browser_find";

type Block = {
	kind: "snapshot" | "find";
	/** Offset of the heading line. */
	start: number;
	/** Offset where the text under the heading starts. */
	bodyStart: number;
	/** Offset just after the block's last line (and its newline, when it has one). */
	end: number;
};

/**
 * The page-text blocks of one result: a `### Snapshot` section that carries a fenced YAML tree (a
 * link to the snapshot file or a `### Snapshot changes since` diff is not one), and, for
 * `browser_find`, its `### Result` section.
 */
function pageTextBlocks(text: string, tool: string): Block[] {
	// Most results (clicks, evaluates, errors) carry no page text: skip the line scan for them.
	if (!text.includes("### Snapshot") && !(tool === FIND_TOOL && text.includes("### Result")))
		return [];
	const starts = [0];
	for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") starts.push(i + 1);
	const lineAt = (i: number): string =>
		i >= starts.length
			? ""
			: text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] - 1 : text.length);
	const offset = (i: number): number => (i < starts.length ? starts[i] : text.length);
	const blocks: Block[] = [];
	for (let i = 0; i < starts.length; i += 1) {
		const line = lineAt(i);
		if (SNAPSHOT_HEADING.test(line) && /^```ya?ml[ \t]*$/.test(lineAt(i + 1))) {
			let j = i + 2;
			while (j < starts.length && lineAt(j).trimEnd() !== "```") j += 1;
			// An unclosed fence runs to the end of the text.
			blocks.push({
				kind: "snapshot",
				start: starts[i],
				bodyStart: offset(i + 1),
				end: offset(j + 1),
			});
			i = j;
		} else if (tool === FIND_TOOL && /^### Result[ \t]*$/.test(line)) {
			let j = i + 1;
			while (
				j < starts.length &&
				!/^### /.test(lineAt(j)) &&
				!lineAt(j).startsWith("[End of the result of ")
			) {
				j += 1;
			}
			blocks.push({ kind: "find", start: starts[i], bodyStart: offset(i + 1), end: offset(j) });
			i = j - 1;
		}
	}
	return blocks;
}

function noteFor(kind: Block["kind"], omittedLines: number, omittedChars: number): string {
	const how =
		kind === "find"
			? "Narrow it: browser_find with maxResults, or a more specific text or regex."
			: "Narrow it: browser_snapshot with target (a ref) to read one part, or depth to read fewer levels, or browser_find to locate an element.";
	return `[page text cut here: ${omittedLines} more lines (about ${Math.round(omittedChars / 4)} tokens) left out because the page is large. ${how}]`;
}

/** One block cut to the cap at a line boundary, or as it was when it already fits. */
function capBlock(block: string, kind: Block["kind"], cap: number): string {
	if (block.length <= cap) return block;
	const lines = block.split("\n");
	const trailing = lines.at(-1) === "" ? 1 : 0;
	const fenced = kind === "snapshot";
	// The fence's closing line is not content.
	const closing = fenced && lines.at(-1 - trailing)?.trimEnd() === "```" ? 1 : 0;
	const content = lines.slice(0, lines.length - closing - trailing);
	const keep: string[] = [];
	let size = 0;
	// Never below the heading and the opening fence.
	const minimum = fenced ? 2 : 1;
	for (const line of content) {
		if (size + line.length + 1 > cap && keep.length >= minimum) break;
		keep.push(line);
		size += line.length + 1;
	}
	const omitted = content.slice(keep.length);
	if (omitted.length === 0) return block;
	const omittedChars = omitted.reduce((n, l) => n + l.length + 1, 0);
	const note = noteFor(kind, omitted.length, omittedChars);
	return [...keep, ...(fenced ? ["```"] : []), note, ...(trailing ? [""] : [])].join("\n");
}

/** One result's text with its page text replaced by a note (`old`), or capped. */
export function trimResultText(text: string, tool: string, old: boolean): string {
	const blocks = pageTextBlocks(text, tool);
	if (blocks.length === 0) return text;
	let out = "";
	let at = 0;
	for (const b of blocks) {
		out += text.slice(at, b.start);
		if (old) {
			const heading = text.slice(b.start, b.bodyStart);
			const tail = text.slice(b.start, b.end).endsWith("\n") ? "\n" : "";
			out += `${heading.endsWith("\n") ? heading : `${heading}\n`}${OLD_PAGE_TEXT_NOTE}${tail}`;
		} else {
			out += capBlock(text.slice(b.start, b.end), b.kind, PAGE_TEXT_CAP_CHARS);
		}
		at = b.end;
	}
	return out + text.slice(at);
}

/**
 * How many of `n` page texts (oldest first) are old enough to go. The latest stays; the rest go in
 * pairs, so one older text may still be sent: the request's prefix then changes on every second
 * page read instead of on each.
 */
export function trimmedCount(n: number): number {
	return Math.floor(Math.max(0, n - 1) / 2) * 2;
}

/**
 * The tool a call name stands for, when the call is the managed Playwright server's: undefined for
 * every other tool. Identified by the server's config (`isPlaywrightConfig`), never by a name.
 */
export function playwrightToolOf(
	mapping: Record<string, { server: string; tool: string }>,
	servers: ReadonlyArray<{ name: string; url: string }>
): (callName: string) => string | undefined {
	return (callName) => {
		const entry = mapping[callName];
		if (!entry) return undefined;
		const server = servers.find((s) => s.name === entry.server);
		return server && isPlaywrightConfig(server) ? entry.tool : undefined;
	};
}

/**
 * The messages as the model should read them: old Playwright page text replaced by a note, the
 * rest capped. Returns the input itself when nothing changes. `toolOf` maps a call name to the
 * Playwright tool it is, or undefined (see `playwrightToolOf`).
 */
export function trimPlaywrightPageText(
	messages: ChatCompletionMessageParam[],
	toolOf: (callName: string) => string | undefined
): ChatCompletionMessageParam[] {
	const names = new Map<string, string>();
	for (const m of messages) {
		if (m.role !== "assistant" || !m.tool_calls) continue;
		for (const c of m.tool_calls) if (c.type === "function") names.set(c.id, c.function.name);
	}
	const hits: Array<{ index: number; tool: string }> = [];
	messages.forEach((m, index) => {
		if (m.role !== "tool" || typeof m.content !== "string") return;
		const name = names.get(m.tool_call_id);
		const tool = name === undefined ? undefined : toolOf(name);
		if (tool !== undefined && pageTextBlocks(m.content, tool).length > 0)
			hits.push({ index, tool });
	});
	if (hits.length === 0) return messages;
	const gone = trimmedCount(hits.length);
	const out = messages.slice();
	let changed = false;
	hits.forEach((hit, i) => {
		const m = messages[hit.index] as Extract<ChatCompletionMessageParam, { role: "tool" }>;
		const text = m.content as string;
		const next = trimResultText(text, hit.tool, i < gone);
		if (next !== text) {
			out[hit.index] = { ...m, content: next };
			changed = true;
		}
	});
	return changed ? out : messages;
}
