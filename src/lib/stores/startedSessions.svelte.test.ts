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

	it("starts on keep when the check failed, and can be told to delete", async () => {
		stubStartedApi().broken = true;
		const sessions = new StartedSessions({ conversationIds: ids(1) }, true);
		await ready(sessions);
		expect(sessions.status).toBe("failed");
		expect(sessions.decision().agents).toBe("keep");
		sessions.keep = false;
		expect(sessions.decision().agents).toBe("delete");
	});

	it("asks about several projects a few at a time, and merges the answers", async () => {
		const api = stubStartedApi();
		const projectIds = ids(10);
		api.byProject = {
			[projectIds[0]]: [startedItem("one", { conversationId: "1" })],
			[projectIds[9]]: [startedItem("nine", { conversationId: "9" })],
		};
		const release = api.hold();
		const sessions = new StartedSessions({ projectIds }, true);
		await vi.waitFor(() => expect(api.asked).toHaveLength(4));
		release();
		await ready(sessions);
		expect(api.asked.map((q) => q.get("projectId"))).toEqual(projectIds);
		expect(sessions.items.map((item) => item.agentId)).toEqual(["one", "nine"]);
	});

	it("forgets only the sessions of the projects that were deleted", async () => {
		const api = stubStartedApi();
		const [first, second] = ids(2);
		api.byProject = {
			[first]: [startedItem("gone", { conversationId: "1" })],
			[second]: [startedItem("stays", { conversationId: "2" })],
		};
		const sessions = new StartedSessions({ projectIds: [first, second] }, true);
		await ready(sessions);
		sessions.decision().deleted([first]);
		expect(removed("gone")).toBe("deleted");
		expect(removed("stays")).toBeUndefined();
	});

	it("stops asking about projects once one check failed", async () => {
		const api = stubStartedApi();
		api.broken = true;
		const sessions = new StartedSessions({ projectIds: ids(10) }, true);
		await ready(sessions);
		expect(sessions.status).toBe("failed");
		expect(sessions.keep).toBe(true);
		expect(sessions.decision().agents).toBe("keep");
		expect(api.asked).toHaveLength(4);
	});
});
