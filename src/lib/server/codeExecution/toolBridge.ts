/**
 * The chat's end of code mode's tools relay (ADR 0141): serves the `tools` module of a code run in a
 * server sandbox.
 *
 * The sandbox has no network, so the module writes each request as a file in the sandbox's bridge
 * folder and waits for an answer file. This side asks the sandbox, through the manager's exec and
 * file routes, for the next request (one `bridge.py wait` command that returns as soon as a request
 * is there, so nothing polls over HTTP), has the handler answer it, and writes the answer back.
 * Nothing here knows what a tool is: the handler is the chat's own tool-call path.
 *
 * - **Attribution.** The chat makes the run id and tells the daemon; a request is read only under
 *   that id, so the run is whoever the chat started it for, whatever the code writes.
 * - **Overlap.** Up to `MAX_IN_FLIGHT` calls are served at once (the manager allows four commands
 *   at a time on a sandbox: the run itself, one waiting for a request, two writing answers).
 * - **Limits** are in `withRunBudget`: calls, bytes returned and time spent waiting. Hitting one is
 *   an exception in the code, never a silent cut.
 */

import { randomUUID } from "node:crypto";
import { SandboxError, type SandboxExecResult } from "#lib/server/sandbox/client.ts";
import type { SandboxApi } from "./sandboxSessions";

export const BRIDGE_DIR = ".bridge";
const BRIDGE_ABS = `/workspace/${BRIDGE_DIR}`;
/** Calls served at once; the answers are written two at a time (see `serveBridge`). */
export const MAX_IN_FLIGHT = 4;
const MAX_WRITES = 2;
/** One request may be this large (the manager cuts what a command prints at 1 MiB). */
export const MAX_REQUEST_BYTES = 1_000_000;
/** Calls a run may make (owner 2026-12-16). */
export const MAX_CALLS_PER_RUN = 100;
/** What one call, and the whole run, may hand back to the sandbox. */
export const MAX_RESULT_BYTES = 4 * 1024 * 1024;
export const MAX_RUN_RESULT_BYTES = 16 * 1024 * 1024;
/** How long all of a run's calls may wait in total: bounded by the manager's longest command. */
export const MAX_RUN_WAIT_MS = 180_000;
/** The extra time the run's own command is given for that waiting. */
export const BRIDGE_EXEC_EXTRA_SECONDS = Math.ceil(MAX_RUN_WAIT_MS / 1000);
const WAIT_SECONDS = 20;

export type BridgeFailureKind = "unavailable" | "refused" | "declined" | "limit" | "failed";

export interface BridgeToolView {
	name: string;
	description?: string;
	parameters?: unknown;
}

/** What a call answers: the tool's structured content or its text, or why there is none. */
export type BridgeCallOutcome =
	| { ok: true; text: string; structured?: unknown }
	| { ok: false; kind: BridgeFailureKind; error: string };

export interface BridgeHandler {
	list(signal: AbortSignal): Promise<BridgeToolView[]>;
	call(
		name: string,
		args: Record<string, unknown>,
		signal: AbortSignal
	): Promise<BridgeCallOutcome>;
}

type Request =
	| { op: "list"; id: number }
	| { op: "call"; id: number; name: string; arguments: Record<string, unknown> };

function parseRequest(line: string): Request | null {
	try {
		const raw = JSON.parse(line) as Record<string, unknown>;
		if (typeof raw.id !== "number") return null;
		if (raw.op === "list") return { op: "list", id: raw.id };
		if (
			raw.op === "call" &&
			typeof raw.name === "string" &&
			raw.name.length > 0 &&
			raw.name.length <= 200 &&
			typeof raw.arguments === "object" &&
			raw.arguments !== null &&
			!Array.isArray(raw.arguments)
		) {
			return {
				op: "call",
				id: raw.id,
				name: raw.name,
				arguments: raw.arguments as Record<string, unknown>,
			};
		}
	} catch {
		/* not a request */
	}
	return null;
}

/** Wraps a handler with the run's limits. One budget per run. */
export function withRunBudget(
	handler: BridgeHandler,
	limits: {
		maxCalls?: number;
		maxResultBytes?: number;
		maxRunResultBytes?: number;
		maxWaitMs?: number;
		now?: () => number;
	} = {}
): BridgeHandler {
	const maxCalls = limits.maxCalls ?? MAX_CALLS_PER_RUN;
	const maxResult = limits.maxResultBytes ?? MAX_RESULT_BYTES;
	const maxRun = limits.maxRunResultBytes ?? MAX_RUN_RESULT_BYTES;
	const maxWait = limits.maxWaitMs ?? MAX_RUN_WAIT_MS;
	const now = limits.now ?? Date.now;
	let calls = 0;
	let bytes = 0;
	let waited = 0;
	const limit = (error: string): BridgeCallOutcome => ({ ok: false, kind: "limit", error });
	return {
		list: (signal) => handler.list(signal),
		async call(name, args, signal) {
			if (calls >= maxCalls) {
				return limit(
					`This run has already made ${maxCalls} tool calls, the most one run may make. ` +
						"Stop, and tell the person what is left to do."
				);
			}
			if (waited >= maxWait) {
				return limit(
					"This run's calls have used up the time a run may spend waiting on tools. Stop and report."
				);
			}
			calls += 1;
			const started = now();
			let outcome: BridgeCallOutcome;
			try {
				outcome = await handler.call(name, args, signal);
			} finally {
				waited += Math.max(0, now() - started);
			}
			if (!outcome.ok) return outcome;
			const size =
				Buffer.byteLength(outcome.text, "utf8") +
				(outcome.structured === undefined
					? 0
					: Buffer.byteLength(JSON.stringify(outcome.structured) ?? "", "utf8"));
			if (size > maxResult) {
				return limit(
					`The result of ${name} is ${size} bytes, over the ${maxResult} a call may return to code. ` +
						"Ask the tool for less (a filter, a page size)."
				);
			}
			if (bytes + size > maxRun) {
				return limit(
					`This run has received ${bytes} bytes from tools, and this result would pass the ${maxRun} a run may receive.`
				);
			}
			bytes += size;
			return outcome;
		},
	};
}

export interface BridgeRelay {
	/** The run's id, which the daemon is told. */
	runId: string;
	/** Ends the relay: the run is over. Aborts calls still waiting and returns when it is quiet. */
	stop(): Promise<void>;
}

export interface ServeBridgeOptions {
	api: Pick<SandboxApi, "exec" | "putFile">;
	leaseId: string;
	owner: string;
	handler: BridgeHandler;
	runId?: string;
	/** Test hook: how long the loop waits for a request each time. */
	waitSeconds?: number;
}

function encodeAnswer(
	outcome: BridgeCallOutcome | { ok: true; tools: BridgeToolView[] }
): Uint8Array {
	return Buffer.from(JSON.stringify(outcome), "utf8");
}

export async function serveBridge(options: ServeBridgeOptions): Promise<BridgeRelay> {
	const { api, leaseId, owner, handler } = options;
	const runId = options.runId ?? randomUUID().replace(/-/g, "");
	const waitSeconds = options.waitSeconds ?? WAIT_SECONDS;
	const abort = new AbortController();
	let stopped = false;

	await api.exec(
		leaseId,
		{
			cmd: ["sh", "-c", `rm -rf ${BRIDGE_ABS} && mkdir -p ${BRIDGE_ABS}`],
			timeoutSeconds: 10,
		},
		owner
	);
	await api.putFile(leaseId, `${BRIDGE_DIR}/active`, Buffer.from(runId), owner);

	const inFlight = new Set<Promise<void>>();
	let writing = 0;
	const writeWaiters: Array<() => void> = [];
	const writeAnswer = async (n: number, body: Uint8Array) => {
		while (writing >= MAX_WRITES) await new Promise<void>((r) => writeWaiters.push(r));
		writing += 1;
		try {
			await api.putFile(leaseId, `${BRIDGE_DIR}/res-${runId}-${n}.json`, body, owner);
		} catch {
			/* the sandbox is gone: the run's own command reports it */
		} finally {
			writing -= 1;
			writeWaiters.shift()?.();
		}
	};

	async function answer(request: Request): Promise<Uint8Array> {
		try {
			if (request.op === "list") {
				return encodeAnswer({ ok: true, tools: await handler.list(abort.signal) });
			}
			return encodeAnswer(await handler.call(request.name, request.arguments, abort.signal));
		} catch (err) {
			return encodeAnswer({
				ok: false,
				kind: "failed",
				error: err instanceof Error ? err.message : "the call failed",
			});
		}
	}

	const loop = (async () => {
		let n = 1;
		let failures = 0;
		while (!stopped) {
			while (inFlight.size >= MAX_IN_FLIGHT) await Promise.race(inFlight);
			let result: SandboxExecResult;
			try {
				result = await api.exec(
					leaseId,
					{
						cmd: ["python", "/opt/execd/bridge.py", "wait", runId, String(n), String(waitSeconds)],
						timeoutSeconds: waitSeconds + 10,
						maxOutputBytes: MAX_REQUEST_BYTES + 1024,
					},
					owner
				);
			} catch (err) {
				if (stopped) break;
				// The sandbox is gone (the run's command reports that), or busy for a moment.
				if (err instanceof SandboxError && (err.status === 404 || err.status === 410)) break;
				failures += 1;
				if (failures > 20) break;
				await new Promise((r) => setTimeout(r, 200));
				continue;
			}
			failures = 0;
			if (result.exit_code === 3) continue; // nothing yet
			if (result.exit_code !== 0) break; // 4: the run is over
			const mine = n;
			n += 1;
			const request = parseRequest(result.stdout.trim());
			const work = (async () => {
				const body = request
					? await answer(request)
					: encodeAnswer({ ok: false, kind: "failed", error: "the request could not be read" });
				await writeAnswer(mine, body);
			})();
			inFlight.add(work);
			void work.finally(() => inFlight.delete(work));
		}
	})();

	return {
		runId,
		async stop() {
			stopped = true;
			// The marker goes first: the waiting command and any call waiting in the code see the run end.
			await api
				.exec(leaseId, { cmd: ["rm", "-f", `${BRIDGE_ABS}/active`], timeoutSeconds: 10 }, owner)
				.catch(() => undefined);
			abort.abort();
			await loop.catch(() => undefined);
			await Promise.allSettled([...inFlight]);
		},
	};
}
