/**
 * What makes sessions on Auto get the current map: a computer connecting (which is how one that was
 * offline, or every one after an upgrade, gets it) and the administrator's switch.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("#lib/server/codeEnabled.ts", async (original) => ({
	...(await original<typeof import("#lib/server/codeEnabled.ts")>()),
	codeAgentsEnabled: () => true,
	codeAgentsAllowedFor: async () => true,
}));
vi.mock("#lib/server/admin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/admin.ts")>()),
	requireAdmin: async () => ({ email: "admin@example.org" }),
}));

const database = await import("#lib/server/database.ts");
const { ready } = database;
const db = () => database.collections;
const { autoClassMap, saveUserReviewSettings, setDeploymentReviewEnabled } =
	await import("#lib/server/agentReview.ts");
const { autoPolicy } = await import("#lib/types/AgentReview.ts");
const { OpError } = await import("#lib/types/machineProtocol.ts");
const { startAutoMapSync } = await import("./resend.ts");
const { MachineLink } = await import("#lib/server/code/machines.ts");
const { PUT } = await import("../../../routes/api/v2/admin/agent-review/+server.ts");
const { twoUsers } = await import("#lib/server/api/v3/__tests__/apiHarness.ts");
const { fakeComputers, fakeSession } =
	await import("#lib/server/api/v3/__tests__/fakeComputers.ts");

let computers: Awaited<ReturnType<typeof fakeComputers>>;
let stop: () => void;

beforeAll(async () => {
	await ready;
	computers = await fakeComputers();
	stop = startAutoMapSync();
}, 30_000);
afterAll(async () => {
	stop();
	await computers.stop();
});
afterEach(async () => {
	await computers.closeMachines();
	await db().agentReviewUserSettings.deleteMany({});
	await db().agentReviewConfig.deleteMany({});
});

/** An earlier release's map: commands ran with nobody judging them. */
const OLD = { edit: "run", command: "run" } as const;

describe("the Auto map follows", () => {
	it("a computer connecting, and then the administrator's switch", async () => {
		const { owner } = await twoUsers();
		await setDeploymentReviewEnabled(true);
		await saveUserReviewSettings(owner.user._id, { decisionModelId: "judge" });
		const sent: unknown[] = [];
		const c = await computers.machine(owner, {
			machine: { capabilities: { secretRules: true } },
		});
		// The same computer comes back, with a session left on Auto.
		await c.reconnect((m) => {
			m.model.sessions.push(
				fakeSession(c.sessionId, { permissionMode: "ask", autoClasses: OLD }) as never
			);
			m.onOp("session.setPermissionMode", (args: unknown) => {
				const { autoClasses } = args as { autoClasses: unknown };
				Object.assign(m.model.sessions[0], { autoClasses });
				sent.push(autoClasses);
				return {};
			});
		});
		await vi.waitFor(() => expect(sent).toEqual([autoClassMap(autoPolicy(true))]), 10_000);

		await PUT({
			locals: {},
			request: new Request("http://localhost/x", {
				method: "PUT",
				body: JSON.stringify({ enabled: false }),
			}),
		} as never);
		// Without a model, outside access follows the secret rules on a computer that reads them.
		await vi.waitFor(() => expect(sent[1]).toEqual(autoClassMap(autoPolicy(false))), 10_000);
	});
});

describe("before a turn starts on a session on Auto", () => {
	/** A computer whose session kept an old map after the visit on connecting. */
	async function stale(mode: "ok" | "refuses", word: Record<string, unknown> = {}) {
		const { owner } = await twoUsers();
		const ops: Array<[string, unknown]> = [];
		const c = await computers.machine(owner, { machine: { capabilities: { secretRules: true } } });
		c.m.onOp("session.setPermissionMode", (args: unknown) => {
			ops.push(["set", args]);
			if (mode === "refuses") throw new Error("disk full");
			Object.assign(c.m.model.sessions[0], args as object);
			return {};
		});
		c.m.onOp("session.prompt", () => {
			ops.push(["prompt", undefined]);
			return {};
		});
		Object.assign(c.m.model.sessions[0], {
			permissionMode: "ask",
			autoClasses: OLD,
			...word,
		});
		const link = new MachineLink(c.deviceId);
		return { ops, link, sessionId: c.sessionId };
	}

	it("the current map goes first", async () => {
		const { ops, link, sessionId } = await stale("ok");
		await link.sessionPrompt({ sessionId, text: "go" });
		expect(ops.map(([op]) => op)).toEqual(["set", "prompt"]);
		expect(ops[0][1]).toMatchObject({ autoClasses: { command: "ask" }, onlyIfAuto: true });
	});

	it("nothing is sent when the map cannot be applied", async () => {
		const { ops, link, sessionId } = await stale("refuses");
		await expect(link.sessionPrompt({ sessionId, text: "go" })).rejects.toThrow(
			/could not be applied to this session, so nothing was sent/
		);
		expect(ops.map(([op]) => op)).toEqual(["set"]);
	});

	it("a session on another word is only prompted", async () => {
		const { ops, link, sessionId } = await stale("refuses", { autoClasses: undefined });
		await link.sessionPrompt({ sessionId, text: "go" });
		expect(ops.map(([op]) => op)).toEqual(["prompt"]);
	});

	it("a session that cannot be read fails as it is, with nothing said about Auto", async () => {
		const { ops, link, sessionId } = await stale("ok", { autoClasses: undefined });
		const lost = new OpError("unavailable", "the link dropped", { linkLost: true });
		vi.spyOn(link, "sessionGet").mockRejectedValue(lost);
		const err = await link.sessionPrompt({ sessionId, text: "go" }).catch((e) => e);
		expect(err).toBe(lost);
		expect(err.details).toEqual({ linkLost: true });
		expect(ops).toEqual([]);
	});

	it("a map read before a setting was saved is put right after it is sent", async () => {
		const { ops, link, sessionId } = await stale("ok", { autoClasses: undefined });
		await link.sessionSetPermissionMode({ sessionId, mode: "ask", autoClasses: OLD });
		expect(ops.map(([, args]) => (args as { onlyIfAuto?: boolean }).onlyIfAuto)).toEqual([
			undefined,
			true,
		]);
		expect(ops[1][1]).toMatchObject({ autoClasses: { command: "ask" } });
	});
});
