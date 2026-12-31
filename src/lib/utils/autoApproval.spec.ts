import { describe, expect, it } from "vitest";
import {
	classRows,
	expectationLine,
	outcomeText,
	reasonText,
	reviewerFor,
	type AutoSetup,
} from "./autoApproval";

const reviewer: AutoSetup = { reviewerAvailable: true };
const outcomes = (setup = reviewer) =>
	Object.fromEntries(classRows(setup).map((r) => [r.class, r.outcome]));

describe("whether an approval model answers", () => {
	it("needs one on for the user and the computer not opted out", () => {
		expect(reviewerFor(reviewer)).toBe(true);
		expect(reviewerFor({ reviewerAvailable: false })).toBe(false);
		expect(reviewerFor({ ...reviewer, neverReview: true })).toBe(false);
		expect(reviewerFor(null)).toBe(false);
	});
});

describe("the rows of a session on Auto", () => {
	it("with a model: it decides commands, outside access and secrets", () => {
		expect(outcomes()).toEqual({
			edit: "run",
			web: "run",
			agents: "run",
			tools: "run",
			command: "reviewed",
			outside: "reviewed",
			secrets: "reviewed",
			loop: "you",
		});
		expect(expectationLine("studio-laptop", classRows(reviewer))).toBe(
			"Auto on studio-laptop: edits, web, agents and tools run · commands, outside access and secrets go to the approval model · repeated actions come to you"
		);
	});

	it.each([
		["none on for the user", { reviewerAvailable: false }, "deployment"],
		["the computer never using it", { reviewerAvailable: true, neverReview: true }, "device"],
	] as const)(
		"with %s: commands and secrets come to you, outside follows the secret rules",
		(...c) => {
			const [, setup, why] = c;
			expect(outcomes(setup)).toEqual({
				edit: "run",
				web: "run",
				agents: "run",
				tools: "run",
				command: "you",
				outside: "rules",
				secrets: "you",
				loop: "you",
			});
			const rows = classRows(setup);
			for (const cls of ["command", "secrets", "outside"]) {
				expect(rows.find((r) => r.class === cls)?.reason).toBe(why);
			}
			expect(rows.find((r) => r.class === "edit")?.reason).toBe("fixed");
		}
	);

	it("repeated actions always come to you", () => {
		const loop = classRows(reviewer).find((r) => r.class === "loop");
		expect(loop && reasonText(loop)).toBe("Always comes to you");
	});

	it("names no machine limit anywhere in its words", () => {
		for (const row of classRows(reviewer)) {
			expect(`${outcomeText(row)} ${reasonText(row)}`).not.toMatch(/limit|refused|older/i);
		}
	});
});
