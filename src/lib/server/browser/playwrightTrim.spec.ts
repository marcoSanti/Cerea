import { describe, expect, it } from "vitest";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import {
	OLD_PAGE_TEXT_NOTE,
	PAGE_TEXT_CAP_CHARS,
	playwrightToolOf,
	trimmedCount,
	trimPlaywrightPageText,
	trimResultText,
} from "./playwrightTrim";
import { markUntrustedResult } from "../textGeneration/untrusted";

const SERVERS = [
	{ name: "Browser · on box", url: "machine://dev1/cerea-playwright?user=u" },
	{ name: "cerea-playwright", url: "https://x.example/mcp" },
	{ name: "other", url: "https://o.example/mcp" },
];
const MAPPING = {
	snap: { server: "Browser · on box", tool: "browser_snapshot" },
	find: { server: "Browser · on box", tool: "browser_find" },
	click: { server: "Browser · on box", tool: "browser_click" },
	ev: { server: "Browser · on box", tool: "browser_evaluate" },
	bare: { server: "cerea-playwright", tool: "browser_snapshot" },
	foreign: { server: "other", tool: "browser_snapshot" },
};
const toolOf = playwrightToolOf(MAPPING, SERVERS);

const snapshot = (n: number, rev = "") =>
	[
		"### Page",
		"- Page URL: https://a.example/",
		`### Snapshot${rev}`,
		"```yaml",
		...Array.from({ length: n }, (_, i) => `- link "Item ${i}" [ref=e${i + 1}]`),
		"```",
	].join("\n");

const FIND = (n: number) =>
	[
		"### Result",
		'Found 2 matches for "x":',
		"",
		...Array.from({ length: n }, (_, i) => `- button "B${i}" [ref=e${i}]`),
	].join("\n");

const CLICK = [
	"### Page",
	"- Page URL: https://a.example/",
	"### Snapshot r2",
	"- [Snapshot](out/page.yml)",
	"### Snapshot changes since r1",
	"```diff",
	'-   button "Save" [ref=e50]',
	'+   button "Save" [active] [ref=e50]',
	"```",
	"### Events",
	'- Downloaded file report.pdf to "/tmp/report.pdf"',
].join("\n");

let seq = 0;
function round(name: string, text: string, mark = true): ChatCompletionMessageParam[] {
	const id = `c${seq++}`;
	return [
		{
			role: "assistant",
			content: null,
			tool_calls: [{ id, type: "function", function: { name, arguments: "{}" } }],
		},
		{ role: "tool", tool_call_id: id, content: mark ? markUntrustedResult(name, text) : text },
	];
}
const texts = (ms: ChatCompletionMessageParam[]) =>
	ms.filter((m) => m.role === "tool").map((m) => m.content as string);

describe("trimmedCount", () => {
	it("keeps the latest and trims in pairs", () => {
		expect([0, 1, 2, 3, 4, 5, 6].map(trimmedCount)).toEqual([0, 0, 0, 2, 2, 4, 4]);
	});
});

describe("trimPlaywrightPageText", () => {
	it("keeps the latest page text and replaces older ones once two are old", () => {
		const ms = [
			{ role: "user" as const, content: "go" },
			...round("snap", snapshot(5, " r1")),
			...round("snap", snapshot(5, " r2")),
			...round("snap", snapshot(5, " r3")),
		];
		const out = texts(trimPlaywrightPageText(ms, toolOf));
		expect(out[0]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(out[0]).not.toContain("[ref=e1]");
		expect(out[0]).toContain("### Snapshot r1");
		expect(out[0]).toContain("[Result of snap:");
		expect(out[1]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(out[2]).toBe(texts(ms)[2]);
	});

	it("batches: one older text is still sent, so the prefix changes every second read", () => {
		const base = [{ role: "user" as const, content: "go" }, ...round("snap", snapshot(3))];
		const two = [...base, ...round("snap", snapshot(3))];
		expect(trimPlaywrightPageText(two, toolOf)).toBe(two);
		const three = [...two, ...round("snap", snapshot(3))];
		const four = [...three, ...round("snap", snapshot(3))];
		// Rounds 3 and 4 send the same first two messages.
		expect(texts(trimPlaywrightPageText(four, toolOf)).slice(0, 2)).toEqual(
			texts(trimPlaywrightPageText(three, toolOf)).slice(0, 2)
		);
		expect(texts(trimPlaywrightPageText(four, toolOf))[2]).not.toContain(OLD_PAGE_TEXT_NOTE);
	});

	it("is a pure function of the messages: a rebuilt history gets the same request", () => {
		let live: ChatCompletionMessageParam[] = [{ role: "user", content: "go" }];
		for (let i = 0; i < 7; i += 1)
			live = [...live, ...round(i % 2 ? "find" : "snap", i % 2 ? FIND(4) : snapshot(4))];
		const replayed = JSON.parse(JSON.stringify(live)) as ChatCompletionMessageParam[];
		expect(trimPlaywrightPageText(replayed, toolOf)).toEqual(trimPlaywrightPageText(live, toolOf));
		// And what it returns is stable under a second application.
		const once = trimPlaywrightPageText(live, toolOf);
		expect(trimPlaywrightPageText(once, toolOf)).toEqual(once);
	});

	it("touches only the managed Playwright server's results (by config, not by name)", () => {
		const ms = [
			...round("foreign", snapshot(4)),
			...round("foreign", snapshot(4)),
			...round("foreign", snapshot(4)),
			...round("ev", snapshot(4)),
			...round("web_fetch", snapshot(4)),
		];
		expect(trimPlaywrightPageText(ms, toolOf)).toBe(ms);
		// The bare name matches, a local connector's display name does too (its machine address).
		const bare = [
			...round("bare", snapshot(4)),
			...round("bare", snapshot(4)),
			...round("snap", snapshot(4)),
		];
		expect(texts(trimPlaywrightPageText(bare, toolOf))[0]).toContain(OLD_PAGE_TEXT_NOTE);
		// A server merely named like the managed one, at another address, is not it.
		const lookalike = playwrightToolOf({ snap: { server: "x", tool: "browser_snapshot" } }, [
			{ name: "x", url: "machine://d/cerea-playwright-fork?user=u" },
		]);
		expect(lookalike("snap")).toBeUndefined();
	});

	it("replaces only the snapshot/find block; diffs, events and downloads stay verbatim", () => {
		const mixed = `${snapshot(3, " r1")}\n### Events\n- Downloaded file a.pdf to "/x/a.pdf"`;
		const ms = [
			...round("click", CLICK),
			...round("snap", mixed),
			...round("find", FIND(3)),
			...round("click", CLICK),
			...round("snap", snapshot(2)),
		];
		const out = texts(trimPlaywrightPageText(ms, toolOf));
		// Click results have no page text: unchanged, diff refs and download lines included.
		expect(out[0]).toBe(texts(ms)[0]);
		expect(out[3]).toBe(texts(ms)[3]);
		expect(out[0]).toContain("[ref=e50]");
		// The old snapshot keeps its page header and events.
		expect(out[1]).toContain("- Page URL: https://a.example/");
		expect(out[1]).toContain('- Downloaded file a.pdf to "/x/a.pdf"');
		expect(out[1]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(out[1]).not.toContain('link "Item 0"');
		// The old find lost its listing; the latest snapshot is whole.
		expect(out[2]).toContain("### Result");
		expect(out[2]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(out[2]).not.toContain("B0");
		expect(out[4]).toBe(texts(ms)[4]);
	});

	it("treats a snapshot block inside any other Playwright result as page text, but not a link or an evaluate result", () => {
		const withTree = "### Ran Playwright code\n```js\nawait page.goto('x');\n```\n" + snapshot(3);
		const ev = '### Result\n```json\n{"a": 1}\n```';
		const ms = [
			...round("click", withTree),
			...round("ev", ev),
			...round("click", withTree),
			...round("click", withTree),
		];
		const out = texts(trimPlaywrightPageText(ms, toolOf));
		expect(out[0]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(out[0]).toContain("await page.goto('x');");
		expect(out[1]).toBe(texts(ms)[1]);
		expect(out[3]).toBe(texts(ms)[3]);
	});

	it("leaves an error result and an unmarked result alone, and works on unmarked text", () => {
		const ms = [
			...round("snap", "Error: timeout", false),
			...round("snap", snapshot(2), false),
			...round("snap", snapshot(2), false),
			...round("snap", snapshot(2), false),
		];
		const out = texts(trimPlaywrightPageText(ms, toolOf));
		expect(out[0]).toBe("Error: timeout");
		expect(out[1]).toContain(OLD_PAGE_TEXT_NOTE);
		expect(out[3]).toBe(texts(ms)[3]);
	});
});

describe("the per-result cap", () => {
	const big = snapshot(8000, " r1"); // far over the cap

	it("cuts a huge snapshot at a line boundary, closes the fence and says how to narrow", () => {
		expect(big.length).toBeGreaterThan(PAGE_TEXT_CAP_CHARS);
		const out = trimResultText(big, "browser_snapshot", false);
		expect(out.length).toBeLessThan(PAGE_TEXT_CAP_CHARS + 1000);
		const lines = out.split("\n");
		// Every kept content line is a whole line of the original, refs intact.
		for (const l of lines.filter((l) => l.startsWith("- link")))
			expect(big.split("\n")).toContain(l);
		expect(lines.at(-2)).toBe("```");
		expect(lines.at(-1)).toMatch(/^\[page text cut here: \d+ more lines/);
		expect(out).toContain("target");
		expect(out).toContain("depth");
		expect(out).toContain("### Page");
	});

	it("caps browser_find with a pointer to maxResults, and applies to the latest result too", () => {
		const out = trimResultText(FIND(9000), "browser_find", false);
		expect(out).toContain("maxResults");
		expect(out.length).toBeLessThan(PAGE_TEXT_CAP_CHARS + 1000);
		const ms = round("snap", big);
		const trimmed = trimPlaywrightPageText(ms, toolOf);
		expect(texts(trimmed)[0].length).toBeLessThan(PAGE_TEXT_CAP_CHARS + 1500);
		expect(texts(trimmed)[0]).toContain("[End of the result of snap.");
	});

	it("leaves a result under the cap untouched", () => {
		const text = snapshot(100);
		expect(trimResultText(text, "browser_snapshot", false)).toBe(text);
	});

	it("keeps the diff and events after a capped block", () => {
		const text = `${big}\n### Events\n- Downloaded file a.pdf to "/x/a.pdf"`;
		const out = trimResultText(text, "browser_snapshot", false);
		expect(out.endsWith('- Downloaded file a.pdf to "/x/a.pdf"')).toBe(true);
	});
});
