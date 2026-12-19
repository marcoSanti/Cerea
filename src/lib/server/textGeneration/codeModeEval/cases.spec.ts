import { describe, expect, it } from "vitest";
import { BIG_OVERDUE, CASES, ISSUES, callTool, firstCommonFreeSlot, TOOLS } from "./cases";

describe("code mode evaluation cases", () => {
	it("has data that makes every case answerable and non-trivial", () => {
		expect(ISSUES).toHaveLength(40);
		expect(BIG_OVERDUE.length).toBeGreaterThan(0);
		expect(firstCommonFreeSlot()).not.toBeNull();
		expect(callTool("export_orders", {}).split("\n")).toHaveLength(501);
	});

	it("answers every tool deterministically", () => {
		for (const t of TOOLS) {
			const args =
				t.name === "get_issue" ? { id: 1 } : t.name === "get_calendar" ? { person: "Ana" } : {};
			expect(callTool(t.name, args)).toBe(callTool(t.name, args));
		}
	});

	it("accepts the right answer and rejects a wrong one for each case", () => {
		const right: Record<string, string> = {
			"bulk-assignees": Object.entries(
				ISSUES.reduce<Record<string, number>>(
					(m, i) => ({ ...m, [i.assignee]: (m[i.assignee] ?? 0) + 1 }),
					{}
				)
			)
				.map(([n, c]) => `${n}: ${c}`)
				.join("\n"),
			"filter-orders": BIG_OVERDUE.join(", "),
			"join-calendars": `**${firstCommonFreeSlot()}**`,
			"single-lookup": `Issue 17 is ${ISSUES[16].status} and ${ISSUES[16].assignee} has it.`,
			"two-lookups": `${ISSUES[2].assignee} and ${ISSUES[3].assignee}`,
		};
		for (const c of CASES) {
			expect(c.check(right[c.id]), c.id).toBe(true);
			expect(c.check("I could not find out."), c.id).toBe(false);
		}
	});
});
