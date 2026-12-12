/**
 * What the signed-in account may do and where this computer stands in Cerea, read from the
 * server with the profile's own web session (the one the Cerea window is signed in with). Both
 * answers are optional: signed out, offline or an older server make them `unknown`, and the
 * panel then says nothing it cannot back.
 */

/** Cerea answers in superjson: the value is under `json`. A plain object is read as it is. */
export function unwrapSuperjson(v: unknown): unknown {
	return v !== null && typeof v === "object" && "json" in v ? (v as { json: unknown }).json : v;
}

/** `codeAgentsEnabled` of `/api/v2/feature-flags`: per user (the gateway's `code_agents` capability, ADR 0096). */
export function codeAgentsAllowed(body: unknown): boolean | undefined {
	const v = unwrapSuperjson(body);
	const flag = (v as { codeAgentsEnabled?: unknown } | null)?.codeAgentsEnabled;
	return typeof flag === "boolean" ? flag : undefined;
}

/**
 * Whether this computer is confirmed in the Agents panel, from `/api/v2/code/devices`. The computer
 * is matched by the machine id galopin keeps in its `machine-id` file (the server sends it as
 * `machineId`); only a server that sends no id (older, or null) is matched by the name the computer
 * registers (its host name). A pending row reads as "waiting for confirmation", a paired one as
 * confirmed, none as unknown.
 */
export function confirmationOf(
	body: unknown,
	hostName: string,
	machineId?: string
): "pending" | "confirmed" | "unknown" {
	const v = unwrapSuperjson(body) as { devices?: unknown } | null;
	if (!Array.isArray(v?.devices)) return "unknown";
	type Row = { name?: unknown; status?: unknown; machineId?: unknown };
	const rows = v.devices as Row[];
	const hasIds = rows.some((d) => typeof d?.machineId === "string" && d.machineId);
	const mine =
		machineId && hasIds
			? rows.filter((d) => d?.machineId === machineId)
			: rows.filter(
					(d) => typeof d?.name === "string" && d.name.toLowerCase() === hostName.toLowerCase()
				);
	if (mine.some((d) => d.status === "pending")) return "pending";
	if (mine.some((d) => d.status === "paired")) return "confirmed";
	return "unknown";
}

export type GetJson = (path: string) => Promise<unknown | undefined>;

export interface AccountFacts {
	codeAgents: "allowed" | "not-allowed" | "unknown";
	confirmation: "pending" | "confirmed" | "unknown";
}

export async function readAccount(
	get: GetJson,
	hostName: string,
	wantConfirmation: boolean,
	machineId?: string
): Promise<AccountFacts> {
	const flag = codeAgentsAllowed(await get("/api/v2/feature-flags").catch(() => undefined));
	const confirmation =
		wantConfirmation && flag !== false
			? confirmationOf(
					await get("/api/v2/code/devices").catch(() => undefined),
					hostName,
					machineId
				)
			: "unknown";
	return {
		codeAgents: flag === undefined ? "unknown" : flag ? "allowed" : "not-allowed",
		confirmation,
	};
}
