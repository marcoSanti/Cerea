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
 * Whether this computer is confirmed in the Agents panel, from `/api/v2/code/devices`. The list
 * does not carry galopin's machine id, so the computer is matched by the name it registers (its host
 * name): a pending row with that name reads as "waiting for confirmation", a paired one as
 * confirmed, none as unknown.
 */
export function confirmationOf(
	body: unknown,
	hostName: string
): "pending" | "confirmed" | "unknown" {
	const v = unwrapSuperjson(body) as { devices?: unknown } | null;
	if (!Array.isArray(v?.devices)) return "unknown";
	const mine = (v.devices as { name?: unknown; status?: unknown }[]).filter(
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
	wantConfirmation: boolean
): Promise<AccountFacts> {
	const flag = codeAgentsAllowed(await get("/api/v2/feature-flags").catch(() => undefined));
	const confirmation =
		wantConfirmation && flag !== false
			? confirmationOf(await get("/api/v2/code/devices").catch(() => undefined), hostName)
			: "unknown";
	return {
		codeAgents: flag === undefined ? "unknown" : flag ? "allowed" : "not-allowed",
		confirmation,
	};
}
