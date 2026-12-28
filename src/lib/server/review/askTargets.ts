/** What an ask runs or touches, read from the ask alone. Pure, with no imports of the service. */
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";
import { acpCommandOf, commandOf, str, workingDirOf } from "#lib/utils/askMetadata.ts";

export { str };

/** The command or path of one ask, from its patterns and metadata. An ACP engine's ask carries its
 * command in `metadata.acp`, and no patterns. */
export function targetsOf(request: PermissionRequest): {
	command?: string;
	path?: string;
	all: string[];
} {
	const md = request.metadata ?? {};
	const mdCommand = commandOf(md);
	const mdPath = str(md["filepath"]) ?? str(md["filePath"]) ?? str(md["path"]) ?? str(md["file"]);
	const patterns = (request.patterns ?? []).filter((p) => typeof p === "string");
	const all = [...patterns, ...(mdCommand ? [mdCommand] : []), ...(mdPath ? [mdPath] : [])];
	if (request.tool === "bash") return { command: mdCommand ?? patterns.join("\n"), all };
	return { path: mdPath ?? patterns.join(", "), all, ...(mdCommand ? { command: mdCommand } : {}) };
}

/** Where the shell tool was asked to run, or `undefined`. */
export function workingDir(request: PermissionRequest): string | undefined {
	return workingDirOf(request.metadata ?? {});
}

export function isCommand(request: PermissionRequest): boolean {
	return (
		request.tool === "bash" ||
		request.tool === "execute" ||
		acpCommandOf(request.metadata ?? {}) !== undefined
	);
}
