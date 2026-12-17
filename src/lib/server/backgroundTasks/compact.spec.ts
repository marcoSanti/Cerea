import { describe, expect, it } from "vitest";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { compactThread } from "./compact";

const round = (n: number, size: number): ChatCompletionMessageParam[] => [
	{
		role: "assistant",
		content: null,
		tool_calls: [
			{ id: `c${n}`, type: "function", function: { name: "web_fetch", arguments: "{}" } },
		],
	},
	{ role: "tool", tool_call_id: `c${n}`, content: `result ${n} ` + "x".repeat(size) },
];

const thread = (rounds: number, size: number): ChatCompletionMessageParam[] => [
	{ role: "user", content: "the brief" },
	...Array.from({ length: rounds }, (_, i) => round(i, size)).flat(),
	{ role: "assistant", content: "the answer" },
	{ role: "user", content: "and now this" },
];

/** Every tool message follows an assistant message that made its call. */
function valid(messages: ChatCompletionMessageParam[]): boolean {
	let open = new Set<string>();
	for (const m of messages) {
		if (m.role === "assistant") open = new Set((m.tool_calls ?? []).map((c) => c.id));
		else if (m.role === "tool") {
			if (!open.has(m.tool_call_id)) return false;
		} else open = new Set();
	}
	return true;
}

describe("compactThread", () => {
	it("leaves a small thread alone", () => {
		const small = thread(2, 50);
		expect(compactThread(small, 100_000)).toBe(small);
	});

	it("cuts the older tool results first and keeps the recent ones whole", () => {
		const big = thread(20, 4_000);
		const out = compactThread(big, 60_000);
		expect(out).toHaveLength(big.length);
		const first = out[2];
		expect(first.role).toBe("tool");
		expect(String(first.content)).toContain("left out");
		expect(String(first.content).length).toBeLessThan(800);
		// The last round's result is whole.
		const lastTool = [...out].reverse().find((m) => m.role === "tool");
		expect(String(lastTool?.content)).not.toContain("left out");
		expect(valid(out)).toBe(true);
	});

	it("then drops the oldest rounds for a note, keeping the brief and the latest messages", () => {
		const big = thread(60, 4_000);
		const out = compactThread(big, 20_000);
		expect(out[0]).toEqual({ role: "user", content: "the brief" });
		expect(String(out[1].content)).toContain("left out");
		expect(out.at(-1)).toEqual({ role: "user", content: "and now this" });
		expect(out.at(-2)).toEqual({ role: "assistant", content: "the answer" });
		expect(JSON.stringify(out).length).toBeLessThanOrEqual(20_000);
		expect(valid(out)).toBe(true);
		// Never starts a kept stretch on a result whose call was dropped.
		expect(out[2].role).not.toBe("tool");
	});

	it("keeps the last message even when nothing else fits", () => {
		const out = compactThread(thread(5, 50_000), 1_000);
		expect(out[0]).toEqual({ role: "user", content: "the brief" });
		expect(out.at(-1)).toEqual({ role: "user", content: "and now this" });
		expect(valid(out)).toBe(true);
	});
});
