import { describe, expect, it } from "vitest";
import { isAcknowledgement } from "./retrievalSkip";

describe("isAcknowledgement", () => {
	it.each([
		"ok",
		"OK!",
		"okay thanks",
		"go ahead",
		"Go ahead.",
		"ok go ahead",
		"thanks",
		"thank you",
		"yes",
		"no",
		"yes please",
		"do it",
		"vai",
		"vai pure",
		"grazie",
		"grazie mille!",
		"sì",
		"si",
		"no",
		"perfetto, grazie",
		"va bene",
		"procedi",
	])("skips %j", (text) => expect(isAcknowledgement(text)).toBe(true));

	it.each([
		"",
		"why?",
		"e il backup?",
		"ok?",
		"no, the other one",
		"yes the backup plan",
		"ok but what about the NAS",
		"sì ma il server",
		"vai con il piano di backup",
		"backup",
		"What's 15% of 240",
		"ok ok ok ok ok",
		"thank you very much indeed",
	])("searches for %j", (text) => expect(isAcknowledgement(text)).toBe(false));
});
