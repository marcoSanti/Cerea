import { afterEach, describe, expect, it, vi } from "vitest";
import { startedItem, stubStartedApi } from "#lib/components/__tests__/startedApi.ts";
import { agentSessionRemovals } from "#lib/stores/agentSessionRemovals.svelte.ts";
import { StartedSessions } from "./startedSessions.svelte.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, "0"));
const ready = (sessions: StartedSessions) => vi.waitFor(() => expect(sessions.loading).toBe(false));
const removed = (id: string) => agentSessionRemovals[`c1:${id}`];

afterEach(() => vi.unstubAllGlobals());

describe("StartedSessions", () => {
	it("asks nothing without coding agents, or about no chat", () => {
		const api = stubStartedApi([startedItem("x")]);
		for (const sessions of [
			new StartedSessions({ conversationIds: ids(1) }, false),
			new StartedSessions({ conversationIds: [] }, true),
			new StartedSessions({ all: true }, false),
		]) {
			expect(sessions.status).toBe("ready");
			expect(sessions.decision().agents).toBeUndefined();
		}
		expect(api.asked).toHaveLength(0);
	});

	it("asks about a hundred chats at a time, and about a project or everything once", async () => {
		const api = stubStartedApi();
		await ready(new StartedSessions({ conversationIds: ids(201) }, true));
		expect(api.asked.map((q) => q.get("conversationIds")?.split(",").length)).toEqual([
			100, 100, 1,
		]);
		await ready(new StartedSessions({ projectId: "p".repeat(24) }, true));
		expect(api.asked[3].get("projectId")).toBe("p".repeat(24));
		await ready(new StartedSessions({ all: true }, true));
		expect(api.asked[4].get("all")).toBe("true");
	});

	it("says delete unless the box is ticked, and nothing when there are no sessions", async () => {
		stubStartedApi();
		const none = new StartedSessions({ conversationIds: ids(1) }, true);
		await ready(none);
		expect(none.decision().agents).toBeUndefined();

		stubStartedApi([startedItem("one")]);
		const some = new StartedSessions({ conversationIds: ids(1) }, true);
		await ready(some);
		expect(some.decision().agents).toBe("delete");
		some.keep = true;
		expect(some.decision().agents).toBe("keep");
	});

	it("marks as deleted only what went: not kept ones, nor another chat's", async () => {
		stubStartedApi([
			startedItem("mine", { conversationId: "1" }),
			startedItem("theirs", { conversationId: "2" }),
		]);
		const sessions = new StartedSessions({ conversationIds: ids(2) }, true);
		await ready(sessions);
		sessions.keep = true;
		sessions.decision().deleted();
		expect(removed("mine")).toBeUndefined();

		sessions.keep = false;
		const decision = sessions.decision();
		expect(removed("mine")).toBeUndefined();
		decision.deleted(["1"]);
		expect(removed("mine")).toBe("deleted");
		expect(removed("theirs")).toBeUndefined();
	});

	it("still says delete, or keep, when the check failed", async () => {
		stubStartedApi().broken = true;
		const sessions = new StartedSessions({ conversationIds: ids(1) }, true);
		await ready(sessions);
		expect(sessions.status).toBe("failed");
		expect(sessions.decision().agents).toBe("delete");
		sessions.keep = true;
		expect(sessions.decision().agents).toBe("keep");
	});
});
