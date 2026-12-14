import { describe, expect, it } from "vitest";
import { KNOWN_BUILTIN_TOOL_NAMES, notOfferedNotes } from "./notOffered";

describe("notOfferedNotes", () => {
	it("says a known builtin this turn does not offer is unavailable, with the reason when known", () => {
		const notes = notOfferedNotes(new Set(["browse"]), {
			agent_read: "the gateway is not answering",
		});
		expect(notes.agent_read).toContain("not available in this chat right now");
		expect(notes.agent_read).toContain("the gateway is not answering");
		expect(notes.agent_read).not.toContain("Unknown");
		expect(notes.search_past_chats).toContain("not available in this chat right now");
		expect(notes.search_knowledge).toBeDefined();
		expect(notes.browse).toBeUndefined();
	});

	it("knows the builtins by name and leaves a truly unknown name out", () => {
		for (const name of ["agent_start", "browse", "doc_edit", "list_knowledge_files"]) {
			expect(KNOWN_BUILTIN_TOOL_NAMES.has(name)).toBe(true);
		}
		expect(notOfferedNotes(new Set()).frobnicate).toBeUndefined();
	});
});
