import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import {
	AgentStepError,
	busyReason,
	holdPlan,
	modelDrivable,
	modelRefusalMessage,
	sessionState,
	startAgentSession,
} from "./agentSessions";
import { OpError, type Session } from "#lib/types/machineProtocol.ts";
import type { MachineLink } from "#lib/server/code/machines.ts";
import type { Model } from "#lib/types/machineProtocol.ts";
import type { CodeDevice } from "#lib/types/CodeAgent.ts";

const idle = {
	status: "idle",
	pendingPermissions: 0,
	updatedAt: new Date().toISOString(),
} as unknown as Session;

const device = { policy: { allowFreeModels: false } } as unknown as Pick<CodeDevice, "policy">;

/** A MachineLink stand-in: records the `backend.models` arguments and answers (or throws). */
function offerLink(answer: (args: { workspaceId?: string }) => Model[]) {
	const calls: Array<{ workspaceId?: string }> = [];
	const link = {
		backendModels: async (args: { workspaceId?: string }) => {
			calls.push(args);
			return { models: answer(args) };
		},
	} as unknown as MachineLink;
	return { link, calls };
}

describe("modelDrivable", () => {
	it("drives a gateway id without asking the machine", async () => {
		const { link, calls } = offerLink(() => {
			throw new Error("the machine must not be asked for a gateway id");
		});
		expect(await modelDrivable(link, device, "pystino/coder", "ws1")).toEqual({ ok: true });
		expect(calls).toEqual([]);
	});

	it("asks the machine with the workspace, and drives a bare alias it stamps as gateway", async () => {
		const { link, calls } = offerLink(() => [
			{ id: "Inkling-2-Mini", label: "Inkling", providerId: "pystino" },
		]);
		expect(await modelDrivable(link, device, "Inkling-2-Mini", "ws1")).toEqual({ ok: true });
		expect(calls).toEqual([{ workspaceId: "ws1" }]);
	});

	it("says not-offered for an id the machine does not offer", async () => {
		const { link } = offerLink(() => [
			{ id: "opencode/coder", label: "Coder", providerId: "opencode" },
		]);
		expect(await modelDrivable(link, device, "never-offered", "ws1")).toEqual({
			ok: false,
			reason: "not-offered",
		});
	});

	it("says policy for an offered model outside the gateway", async () => {
		const { link } = offerLink(() => [
			{ id: "opencode/coder", label: "Coder", providerId: "opencode" },
		]);
		expect(await modelDrivable(link, device, "opencode/coder", "ws1")).toEqual({
			ok: false,
			reason: "policy",
		});
	});

	it("says unreachable when the machine cannot be asked", async () => {
		const link = {
			backendModels: async () => {
				throw new OpError("unavailable", "offline");
			},
		} as unknown as MachineLink;
		expect(await modelDrivable(link, device, "bare-alias", "ws1")).toEqual({
			ok: false,
			reason: "unreachable",
		});
	});

	it("asks once more without the workspace when the machine does not know it", async () => {
		const calls: Array<{ workspaceId?: string }> = [];
		const link = {
			backendModels: async (args: { workspaceId?: string }) => {
				calls.push(args);
				if (args.workspaceId) throw new OpError("not_found", "no such workspace");
				return {
					models: [{ id: "bare-alias", label: "Alias", providerId: "pystino" }],
				};
			},
		} as unknown as MachineLink;
		expect(await modelDrivable(link, device, "bare-alias", "ws-gone")).toEqual({ ok: true });
		expect(calls).toEqual([{ workspaceId: "ws-gone" }, {}]);
	});

	it("words each refusal honestly", () => {
		expect(modelRefusalMessage("policy")).toContain(
			"enrolled without --allow-opencode-provider or --allow-free-models"
		);
		expect(modelRefusalMessage("not-offered")).toContain("does not offer that model");
		expect(modelRefusalMessage("unreachable")).toContain("could not be asked");
		expect(modelRefusalMessage("policy", "The target computer")).toContain("The target computer");
	});
});

describe("a parent whose subagents run in the background", () => {
	it("is not free for a scheduled run while a child works or waits", () => {
		expect(busyReason(idle)).toBeNull();
		const running = { ...idle, childSummary: { children: 1, running: 1, waiting: 0 } } as Session;
		expect(busyReason(running)).toMatch(/subagents still working/);
		const waiting = { ...idle, childSummary: { children: 1, running: 0, waiting: 1 } } as Session;
		expect(busyReason(waiting)).toMatch(/waiting for an approval/);
		expect(sessionState(running)).toBe("working");
		expect(sessionState(waiting)).toBe("needs-you");
		expect(
			sessionState({ ...idle, childSummary: { children: 1, running: 0, waiting: 0 } } as Session)
		).toBe("idle");
	});

	it("lets go of a child that has been silent for hours", () => {
		const old = new Date(Date.now() - 7 * 3600_000).toISOString();
		const stuck = {
			...idle,
			updatedAt: old,
			childSummary: { children: 1, running: 1, waiting: 0 },
		} as Session;
		expect(busyReason(stuck)).toBeNull();
	});
});

describe("commands left running in the background", () => {
	const running = { ...idle, background: { running: 1, persistent: 0 } } as Session;

	it("count as work, but still let a prompt in when asked to", () => {
		expect(sessionState(running)).toBe("working");
		expect(sessionState({ ...running, status: "error" })).toBe("working");
		expect(busyReason(running)).toBe("has background commands still running");
		expect(busyReason(running, { commands: false })).toBeNull();
	});

	it("do not count when left running on purpose", () => {
		const kept = { ...idle, background: { running: 0, persistent: 2 } } as Session;
		expect(sessionState(kept)).toBe("idle");
		expect(busyReason(kept)).toBeNull();
	});
});

/** What `session.create` with modeId "plan" answers, by engine and galopin age. */
const ENGINES = [
	{ engine: "opencode", backend: "opencode", modeId: "plan", word: "ask", hold: false },
	{ engine: "Claude Code", backend: "acp:claude-code", modeId: "plan", word: "ask", hold: false },
	{ engine: "Vibe, new galopin", backend: "acp:vibe", modeId: "ask", word: "deny", hold: true },
	{ engine: "Vibe, older galopin", backend: "acp:vibe", modeId: "ask", word: "ask", hold: true },
	{
		engine: "goose, older galopin",
		backend: "acp:goose",
		modeId: "approve",
		word: "ask",
		hold: true,
	},
] as const;

/** A link that answers a new session as `over` says, and records what it is asked. */
function startLink(over: Record<string, unknown>, permission?: () => never) {
	const calls: string[] = [];
	let word = over.permissionMode as string;
	const link = {
		sessionCreate: async () => ({
			session: { ...idle, id: `s-${Math.random()}`, workspaceId: "ws1", ...over },
		}),
		sessionSetPermissionMode: async ({ mode }: { mode: string }) => {
			calls.push(`permission:${mode}`);
			permission?.();
			word = mode;
			return {};
		},
		sessionPrompt: async () => {
			calls.push(`prompt:${word}`);
			return {};
		},
		autoClassesOnWire: (map: unknown) => map,
	} as unknown as MachineLink;
	return { link, calls };
}

const start = (link: MachineLink, modeId: string | undefined) =>
	startAgentSession(link, {
		workspaceId: "ws1",
		title: "t",
		modeId,
		permissionMode: "allow",
		prompt: "go",
		sender: { userId: new ObjectId(), deviceId: "d1", source: { origin: "chat" } },
	});

describe("Plan only reads on every engine", () => {
	it.each(ENGINES)("$engine", async ({ backend, modeId, word, hold }) => {
		for (const asked of ["plan", undefined]) {
			const { link, calls } = startLink({ backend, modeId, permissionMode: word });
			await start(link, asked);
			// A held session is on Deny when the prompt goes, whatever step the caller passed.
			expect(calls.at(-1)).toBe(hold ? "prompt:deny" : "prompt:allow");
		}
	});

	it("leaves the step alone when Plan was not asked for", async () => {
		const { link, calls } = startLink({ modeId: "ask", permissionMode: "ask" });
		await start(link, "build");
		expect(calls).toEqual(["permission:allow", "prompt:allow"]);
	});

	it.each(["unsupported", "unavailable"] as const)(
		"sends no prompt when Deny cannot be set (%s)",
		async (code) => {
			const { link, calls } = startLink({ modeId: "ask", permissionMode: "ask" }, () => {
				throw new OpError(code, "no");
			});
			await expect(start(link, "plan")).rejects.toBeInstanceOf(AgentStepError);
			expect(calls).toEqual(["permission:deny"]);
		}
	);

	it("holdPlan says Deny on the session it gives back", async () => {
		const { link } = startLink({ modeId: "ask", permissionMode: "ask" });
		const held = await holdPlan(
			link,
			{ ...idle, id: "s", modeId: "ask", permissionMode: "ask" },
			"plan"
		);
		expect(held.permissionMode).toBe("deny");
	});
});
