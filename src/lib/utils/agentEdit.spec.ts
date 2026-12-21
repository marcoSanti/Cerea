import { describe, expect, it } from "vitest";

import { agentEditKindFor } from "./agentEdit.ts";
import { fileSaveBlock } from "./codeFiles.ts";
import type { AgentArtifact } from "./agentArtifactsApi.ts";

const version = (over: Record<string, unknown> = {}) => ({
	sha256: "a".repeat(64),
	size: 5,
	mime: "text/markdown",
	author: "agent" as const,
	at: "2026-12-21T10:00:00Z",
	revision: "r1",
	changedSinceShown: false,
	...over,
});
const copy = (path: string, ...versions: ReturnType<typeof version>[]): AgentArtifact => ({
	id: "f1",
	path,
	versions: versions.length ? versions : [version()],
});
const ask = (over: Partial<Parameters<typeof agentEditKindFor>[0]> = {}) =>
	agentEditKindFor({
		path: "notes.md",
		versionNumber: 1,
		copy: copy("notes.md"),
		listed: 1,
		writable: true,
		...over,
	});

describe("when Edit is offered for a file an agent showed (ADR 0150 item 4)", () => {
	it("offers the kinds the chat edits by hand: a document and a table, by the path", () => {
		expect(ask()).toBe("markdown");
		expect(ask({ path: "data/t.csv", copy: copy("data/t.csv") })).toBe("csv");
		expect(ask({ path: "page.html", copy: copy("page.html") })).toBeNull();
		expect(ask({ path: "main.py", copy: copy("main.py") })).toBeNull();
		expect(ask({ path: "deck.pptx", copy: copy("deck.pptx") })).toBeNull();
	});

	it("is not offered where writing files is not allowed", () => {
		expect(ask({ writable: false })).toBeNull();
	});

	it("follows the same gates as the explorer's editor: deployment, galopin, the machine's policy", () => {
		const device = (fileWrite: boolean, allowed: "allowed" | "denied") => ({
			machine: { capabilities: { fileWrite } },
			policy: { fileWrite: allowed },
		});
		const writable = (deployment: boolean, d: ReturnType<typeof device>) =>
			fileSaveBlock(deployment, d) === null;
		expect(ask({ writable: writable(true, device(true, "allowed")) })).toBe("markdown");
		expect(ask({ writable: writable(false, device(true, "allowed")) })).toBeNull();
		expect(ask({ writable: writable(true, device(false, "allowed")) })).toBeNull();
		expect(ask({ writable: writable(true, device(true, "denied")) })).toBeNull();
	});

	it("edits only the newest copy, and only when nothing follows it", () => {
		const two = copy("notes.md", version(), version({ sha256: "b".repeat(64), revision: "r2" }));
		expect(ask({ copy: two, versionNumber: 1, listed: 2 })).toBeNull();
		expect(ask({ copy: two, versionNumber: 2, listed: 2 })).toBe("markdown");
		// the computer's current file listed after the copies has no copy to guard a write
		expect(ask({ copy: two, versionNumber: 2, listed: 3 })).toBeNull();
		expect(ask({ copy: two, versionNumber: 3, listed: 3 })).toBeNull();
	});

	it("is not offered without a copy, or a copy with no revision to guard the write", () => {
		expect(ask({ copy: undefined })).toBeNull();
		expect(ask({ copy: copy("notes.md", version({ revision: undefined })) })).toBeNull();
	});

	it("offers the user's own newest version for another edit", () => {
		const mine = copy("notes.md", version(), version({ author: "user", revision: "r2" }));
		expect(ask({ copy: mine, versionNumber: 2, listed: 2 })).toBe("markdown");
	});
});
