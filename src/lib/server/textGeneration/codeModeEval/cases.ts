/**
 * Code mode evaluation cases (ADR 0141, C287). Pure data and checks, no imports, so the script and
 * the unit test both read it. A fake "tracker" connector holds deterministic data; each case has a
 * prompt, whether code mode should be chosen, and a check of the final answer.
 */

export type EvalTool = {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
};

export type EvalCase = {
	id: string;
	prompt: string;
	/** "code": a loop or a large result, code mode should be chosen. "plain": one call, it should not. */
	prefer: "code" | "plain";
	/** Whether the final answer is right. */
	check: (answer: string) => boolean;
};

function prng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

const rand = prng(20261218);
const PEOPLE = ["Ana", "Ben", "Chiara", "Dario", "Elena"];

export type Issue = { id: number; title: string; assignee: string; status: string };
export const ISSUES: Issue[] = Array.from({ length: 40 }, (_, i) => ({
	id: i + 1,
	title: `Issue ${i + 1}`,
	assignee: PEOPLE[Math.floor(rand() * PEOPLE.length)],
	status: rand() < 0.3 ? "closed" : "open",
}));

export type Order = { id: string; amount: number; overdue: boolean; region: string };
export const ORDERS: Order[] = Array.from({ length: 500 }, (_, i) => ({
	id: `O-${1000 + i}`,
	amount: Math.round(rand() * 10000),
	overdue: rand() < 0.15,
	region: ["north", "south", "east", "west"][Math.floor(rand() * 4)],
}));

/** Busy hours per person, per weekday (9-17), as [startHour, endHour) pairs. */
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;
function busy(): Record<string, Array<[number, number]>> {
	const out: Record<string, Array<[number, number]>> = {};
	for (const d of DAYS) {
		const slots: Array<[number, number]> = [];
		for (let h = 9; h < 17; h++) if (rand() < 0.6) slots.push([h, h + 1]);
		out[d] = slots;
	}
	return out;
}
export const CALENDARS: Record<string, Record<string, Array<[number, number]>>> = {
	Ana: busy(),
	Ben: busy(),
};

export const TOOLS: EvalTool[] = [
	{
		name: "list_issues",
		description: "List the ids of all issues in the tracker.",
		parameters: { type: "object", properties: {}, required: [] },
	},
	{
		name: "get_issue",
		description: "Get one issue by id: title, assignee and status.",
		parameters: {
			type: "object",
			properties: { id: { type: "number" } },
			required: ["id"],
		},
	},
	{
		name: "export_orders",
		description: "Export all orders as CSV text: id, amount, overdue (true/false), region.",
		parameters: { type: "object", properties: {}, required: [] },
	},
	{
		name: "get_calendar",
		description:
			"Get one person's busy hours for the week. Returns lines like `Mon 9-10` (24-hour clock, one line per busy hour).",
		parameters: {
			type: "object",
			properties: { person: { type: "string", enum: Object.keys(CALENDARS) } },
			required: ["person"],
		},
	},
];

/** The connector's answers. Deterministic. */
export function callTool(name: string, args: Record<string, unknown>): string {
	switch (name) {
		case "list_issues":
			return JSON.stringify(ISSUES.map((i) => i.id));
		case "get_issue": {
			const issue = ISSUES.find((i) => i.id === Number(args.id));
			return issue ? JSON.stringify(issue) : `No issue ${String(args.id)}.`;
		}
		case "export_orders":
			return [
				"id,amount,overdue,region",
				...ORDERS.map((o) => `${o.id},${o.amount},${o.overdue},${o.region}`),
			].join("\n");
		case "get_calendar": {
			const cal = CALENDARS[String(args.person)];
			if (!cal) return `No calendar for ${String(args.person)}.`;
			return DAYS.flatMap((d) => cal[d].map(([a, b]) => `${d} ${a}-${b}`)).join("\n");
		}
		default:
			return `Unknown tool ${name}.`;
	}
}

// Ground truth.
const counts = (): Record<string, number> => {
	const out: Record<string, number> = {};
	for (const i of ISSUES) out[i.assignee] = (out[i.assignee] ?? 0) + 1;
	return out;
};
export const BIG_OVERDUE = ORDERS.filter((o) => o.overdue && o.amount > 9000).map((o) => o.id);
export function firstCommonFreeSlot(): string | null {
	for (const d of DAYS) {
		for (let h = 9; h < 17; h++) {
			const taken = (p: string) => CALENDARS[p][d].some(([a]) => a === h);
			if (!taken("Ana") && !taken("Ben")) return `${d} ${h}`;
		}
	}
	return null;
}

const idsIn = (text: string) => new Set(text.match(/O-\d{4}/g) ?? []);

export const CASES: EvalCase[] = [
	{
		id: "bulk-assignees",
		prefer: "code",
		prompt:
			"Use the tracker. For every issue, look up who it is assigned to, then tell me how many issues each person has. One line per person: `Name: count`.",
		check: (answer) =>
			Object.entries(counts()).every(([n, c]) =>
				new RegExp(`${n}\\W+${c}\\b`, "i").test(answer.replace(/\*/g, ""))
			),
	},
	{
		id: "filter-orders",
		prefer: "code",
		prompt:
			"Export the orders and list the ids of every order that is overdue and has an amount above 9000. Give just the ids.",
		check: (answer) => {
			const got = idsIn(answer);
			return got.size === BIG_OVERDUE.length && BIG_OVERDUE.every((id) => got.has(id));
		},
	},
	{
		id: "join-calendars",
		prefer: "code",
		prompt:
			"Find the first one-hour slot, Monday to Friday between 9 and 17, when both Ana and Ben are free. Answer as `Day hour`, for example `Tue 14`.",
		check: (answer) => {
			const want = firstCommonFreeSlot();
			return want !== null && answer.replace(/\*/g, "").includes(want);
		},
	},
	{
		id: "single-lookup",
		prefer: "plain",
		prompt: "What is the status of issue 17 in the tracker, and who has it?",
		check: (answer) => {
			const i = ISSUES.find((x) => x.id === 17);
			return (
				i !== undefined &&
				new RegExp(i.status, "i").test(answer) &&
				new RegExp(i.assignee, "i").test(answer)
			);
		},
	},
	{
		id: "two-lookups",
		prefer: "plain",
		prompt: "Who is assigned to issue 3, and who to issue 4?",
		check: (answer) =>
			[3, 4].every((n) =>
				new RegExp(ISSUES.find((x) => x.id === n)?.assignee ?? "^$", "i").test(answer)
			),
	},
];
