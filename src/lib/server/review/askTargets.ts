/** What an ask runs or touches, read from the ask alone. Pure, with no imports of the service. */
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";

export function str(v: unknown): string | undefined {
	return typeof v === "string" && v ? v : undefined;
}

/** The command or path of one ask, from its patterns and metadata. An ACP engine's ask carries its
 * command in `metadata.acp`, and no patterns. */
export function targetsOf(request: PermissionRequest): {
	command?: string;
	path?: string;
	all: string[];
} {
	const md = request.metadata ?? {};
	const acp = md["acp"] as { command?: unknown } | undefined;
	const mdCommand = str(md["command"]) ?? str(acp?.command);
	const mdPath = str(md["filepath"]) ?? str(md["filePath"]) ?? str(md["path"]) ?? str(md["file"]);
	const patterns = (request.patterns ?? []).filter((p) => typeof p === "string");
	const all = [...patterns, ...(mdCommand ? [mdCommand] : []), ...(mdPath ? [mdPath] : [])];
	if (request.tool === "bash") return { command: mdCommand ?? patterns.join("\n"), all };
	return { path: mdPath ?? patterns.join(", "), all, ...(mdCommand ? { command: mdCommand } : {}) };
}

/**
 * Where the shell tool was asked to run (galopin's `workdir`/`cwd`, under `acp` for an ACP engine),
 * or `undefined`. Values that differ are all kept: one of them is where it runs.
 */
export function workingDir(request: PermissionRequest): string | undefined {
	const md = request.metadata ?? {};
	const acp = md["acp"] as Record<string, unknown> | undefined;
	const found = [md["workdir"], md["cwd"], acp?.["workdir"], acp?.["cwd"]]
		.filter((v) => v !== undefined && v !== null && v !== "")
		.map((v) => (typeof v === "string" ? v : JSON.stringify(v)));
	return found.length ? [...new Set(found)].join("\n") : undefined;
}

export function isCommand(request: PermissionRequest): boolean {
	const acp = request.metadata?.["acp"] as { command?: unknown } | undefined;
	return request.tool === "bash" || request.tool === "execute" || !!str(acp?.command);
}
