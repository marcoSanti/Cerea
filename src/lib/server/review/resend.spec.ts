/** Sessions on Auto are given Auto's current map (ADR 0109). */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/logger.ts", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const ready_ = vi.hoisted(() => ({
	listener: undefined as ((deviceId: string, userId: unknown) => void) | undefined,
}));
vi.mock("#lib/server/code/machines.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/server/code/machines.ts")>()),
	onAgentMachineReady: (listener: (deviceId: string, userId: unknown) => void) => {
		ready_.listener = listener;
		return () => (ready_.listener = undefined);
	},
}));

import { collections, ready } from "#lib/server/database.ts";
import {
	autoClassMap,
	saveUserReviewSettings,
	setDeploymentReviewEnabled,
} from "#lib/server/agentReview.ts";
import { autoPolicy } from "#lib/types/AgentReview.ts";
import {
	resendAllAutoMaps,
	resendAutoMap,
	resendAutoMapToDevice,
	RETRY_MS,
	startAutoMapSync,
	type ResendDeps,
} from "./resend";

beforeAll(async () => {
	await ready;
});
afterEach(async () => {
	vi.useRealTimers();
	sessions[0] = { id: "auto", permissionMode: "ask", autoClasses: OLD };
	await collections.agentReviewUserSettings.deleteMany({});
	await collections.agentReviewConfig.deleteMany({});
});

/** A map left from an earlier release's choices: commands ran without anyone judging them. */
const OLD = { edit: "ask", command: "run" };
const sessions: Array<Record<string, unknown>> = [
	{ id: "auto", permissionMode: "ask", autoClasses: OLD },
	{ id: "plain-ask", permissionMode: "ask" },
	{ id: "allow", permissionMode: "allow" },
	{ id: "plan", permissionMode: "deny" },
	{ id: "child", parentId: "auto", permissionMode: "ask", autoClasses: OLD },
];

/** Without a model, to a machine that does not read Secret rules (these fake ones): outside asks. */
const WITHOUT = { ...autoClassMap(autoPolicy(false)), outside: "ask" };
const WITH = autoClassMap(autoPolicy(true));

async function withModel(user: ObjectId) {
	await setDeploymentReviewEnabled(true);
	await saveUserReviewSettings(user, { decisionModelId: "judge" });
}

function deps(online: Record<string, boolean>, user = new ObjectId()) {
	const sent: Array<{ device: string; args: Record<string, unknown> }> = [];
	const d: ResendDeps = {
		devices: async () => Object.keys(online),
		connected: () =>
			Object.keys(online)
				.filter((id) => online[id])
				.map((deviceId) => ({ deviceId, userId: user })),
		online: (id) => online[id],
		link: (id) =>
			({
				deviceId: id,
				sessionList: async () => ({ sessions: sessions as never }),
				sessionGet: async ({ sessionId }: { sessionId: string }) => ({
					session: sessions.find((s) => s.id === sessionId),
				}),
				sessionSetPermissionMode: async (args: Record<string, unknown>) => {
					sent.push({ device: id, args });
					return {};
				},
			}) as never,
	};
	return { d, sent };
}

describe("resendAutoMap", () => {
	it("replaces an old map on root sessions on Auto of connected machines only", async () => {
		const user = new ObjectId();
		const { d, sent } = deps({ on: true, off: false }, user);
		expect(await resendAutoMap(user, d)).toBe(1);
		expect(sent).toEqual([
			{
				device: "on",
				args: { sessionId: "auto", mode: "ask", autoClasses: WITHOUT, onlyIfAuto: true },
			},
		]);
	});

	it("sends the map of the moment: a model chosen, then cleared, then the switch", async () => {
		const user = new ObjectId();
		const { d, sent } = deps({ on: true }, user);
		await withModel(user);
		await resendAutoMap(user, d);
		await saveUserReviewSettings(user, { decisionModelId: null });
		await resendAutoMap(user, d);
		await saveUserReviewSettings(user, { decisionModelId: "judge" });
		await setDeploymentReviewEnabled(false);
		expect(await resendAllAutoMaps(d)).toBe(1);
		expect(sent.map((s) => s.args.autoClasses)).toEqual([WITH, WITHOUT, WITHOUT]);
	});

	it("follows a computer's never-use switch, for the user's own computer only", async () => {
		const user = new ObjectId();
		const device = new ObjectId();
		await withModel(user);
		await collections.codeDevices.insertOne({
			_id: device,
			userId: user,
			machineId: `m-${device}`,
			neverReview: true,
		} as never);
		const id = device.toString();
		const { d, sent } = deps({ [id]: true }, user);
		expect(await resendAutoMapToDevice(user, id, d)).toBe(1);
		await collections.codeDevices.updateOne({ _id: device }, { $set: { neverReview: false } });
		expect(await resendAutoMapToDevice(user, id, d)).toBe(1);
		expect(sent.map((s) => s.args.autoClasses)).toEqual([WITHOUT, WITH]);
		expect(await resendAutoMapToDevice(user, "someone-elses", d)).toBe(0);
		await collections.codeDevices.deleteOne({ _id: device });
	});

	it("gives a computer the current map as it connects", async () => {
		const user = new ObjectId();
		await withModel(user);
		const { d, sent } = deps({ on: true }, user);
		const stop = startAutoMapSync(d);
		ready_.listener?.("on", user);
		await vi.waitFor(() => expect(sent.map((s) => s.args.autoClasses)).toEqual([WITH]));
		stop();
	});

	it("tries again while the computer stays connected, and stops once it has worked", async () => {
		const user = new ObjectId();
		let lists = 0;
		const { d, sent } = deps({ on: true }, user);
		const link = d.link;
		d.link = (id) => {
			const working = link(id);
			return {
				...working,
				sessionList: async () => {
					lists += 1;
					if (lists === 1) throw new Error("the engine is not up");
					return working.sessionList();
				},
			} as never;
		};
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const first = resendAutoMap(user, d);
		await vi.advanceTimersByTimeAsync(0);
		expect(await first).toBe(0);
		await vi.advanceTimersByTimeAsync(RETRY_MS[0]);
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(RETRY_MS[RETRY_MS.length - 1] * 2);
		expect(lists).toBe(2);
	});

	it("skips a session that already carries the map, and never throws on a machine that fails", async () => {
		const user = new ObjectId();
		sessions[0] = { id: "auto", permissionMode: "ask", autoClasses: WITHOUT };
		const { d, sent } = deps({ on: true }, user);
		expect(await resendAutoMap(user, d)).toBe(0);
		expect(sent).toHaveLength(0);
		const broken: ResendDeps = {
			...d,
			online: () => true,
			link: () =>
				({
					sessionList: async () => {
						throw new Error("offline");
					},
				}) as never,
		};
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		expect(await resendAutoMap(user, broken)).toBe(0);
		vi.clearAllTimers();
	});

	it("does not wait for one computer before visiting the next", async () => {
		const user = new ObjectId();
		const { d, sent } = deps({ stuck: true, on: true }, user);
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => (release = resolve));
		const link = d.link;
		d.link = (id) =>
			id === "stuck"
				? ({ sessionList: () => held.then(() => ({ sessions: [] })) } as never)
				: link(id);
		const done = resendAutoMap(user, d);
		await vi.waitFor(() => expect(sent.map((s) => s.device)).toEqual(["on"]));
		release();
		expect(await done).toBe(1);
	});

	it("runs one visit of a computer at a time, and one more for every save made meanwhile", async () => {
		const user = new ObjectId();
		const { d } = deps({ on: true }, user);
		const releases: Array<() => void> = [];
		let lists = 0;
		d.link = () =>
			({
				sessionList: async () => {
					lists += 1;
					await new Promise<void>((resolve) => releases.push(resolve));
					return { sessions: [] };
				},
			}) as never;
		const first = resendAutoMap(user, d);
		await vi.waitFor(() => expect(lists).toBe(1));
		const later = [resendAutoMap(user, d), resendAutoMap(user, d), resendAutoMap(user, d)];
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(lists).toBe(1);
		releases[0]();
		await vi.waitFor(() => expect(lists).toBe(2));
		releases[1]();
		await Promise.all([first, ...later]);
		expect(lists).toBe(2);
	});

	it("reads the map again for each session", async () => {
		const user = new ObjectId();
		await withModel(user);
		const sent: unknown[] = [];
		const d: ResendDeps = {
			devices: async () => ["on"],
			connected: () => [],
			online: () => true,
			link: () =>
				({
					deviceId: "on",
					sessionList: async () => ({
						sessions: ["a", "b"].map((id) => ({ id, permissionMode: "ask", autoClasses: OLD })),
					}),
					sessionGet: async ({ sessionId }: { sessionId: string }) => ({
						session: { id: sessionId, permissionMode: "ask", autoClasses: OLD },
					}),
					sessionSetPermissionMode: async (args: { autoClasses: { outside: string } }) => {
						sent.push(args.autoClasses);
						await saveUserReviewSettings(user, { decisionModelId: null });
						return {};
					},
				}) as never,
		};
		await resendAutoMap(user, d);
		expect(sent).toEqual([WITH, WITHOUT]);
	});

	it("leaves a session the user took off Auto after the listing", async () => {
		const user = new ObjectId();
		const { d, sent } = deps({ on: true }, user);
		const link = d.link;
		d.link = (id) =>
			({
				...link(id),
				sessionGet: async () => ({ session: { id: "auto", permissionMode: "deny" } }),
			}) as never;
		expect(await resendAutoMap(user, d)).toBe(0);
		expect(sent).toEqual([]);
	});

	it("asks for the sessions of archived workspaces too", async () => {
		const user = new ObjectId();
		const { d } = deps({ on: true }, user);
		const asked: unknown[] = [];
		d.link = () =>
			({
				sessionList: async (args: unknown) => {
					asked.push(args);
					return { sessions: [] };
				},
			}) as never;
		await resendAutoMap(user, d);
		expect(asked).toEqual([{ includeArchived: true }]);
	});
});
