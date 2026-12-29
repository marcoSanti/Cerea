/** What an ask runs or touches, read from the ask alone. Pure, with no imports of the service. */
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";
import {
	acpCommandOf,
	acpInputOf,
	acpKindOf,
	acpPathsOf,
	commandOf,
	str,
	textsIn,
	workingDirOf,
} from "#lib/utils/askMetadata.ts";

export { str };

/** What an edit writes, by the names engines give it. Every other argument of one is read. */
const CONTENT = new Set(
	"content old_string new_string old_str new_str oldText newText before after file_text path file_path filePath replace_all".split(
		" "
	)
);

function withoutContent(metadata: Record<string, unknown>): unknown {
	const input = acpInputOf(metadata);
	if (acpKindOf(metadata) !== "edit" || !acpPathsOf(metadata).length) return input;
	if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
	const left = Object.entries(input).filter(
		([name, v]) => !CONTENT.has(name) || !["string", "boolean"].includes(typeof v)
	);
	return left.length ? Object.fromEntries(left) : undefined;
}

/** The words of an input that could name a file: prose that mentions one by name is no target. */
const fileWords = (input: unknown): string[] =>
	textsIn(input).flatMap((text) => text.split(/\s+/).filter((word) => /[\\/~.]/.test(word)));

/** The tool as the fixed rules know it: an ACP engine names one by its title. */
export function ruleTool(request: PermissionRequest): string {
	const kind = acpKindOf(request.metadata ?? {});
	return kind === "edit" || kind === "delete" || kind === "move" ? "edit" : request.tool;
}

/** The command or path of one ask, from its patterns and metadata. An ACP engine's ask carries its
 * command, its files or its arguments in `metadata.acp`, and no patterns. `input` is the arguments
 * of a call that runs no command, as JSON; what an edit writes is left out, as for opencode's. */
export function targetsOf(request: PermissionRequest): {
	command?: string;
	path?: string;
	input?: string;
	all: string[];
} {
	const md = request.metadata ?? {};
	const mdCommand = commandOf(md);
	const acpPaths = acpPathsOf(md);
	const mdPath =
		str(md["filepath"]) ??
		str(md["filePath"]) ??
		str(md["path"]) ??
		str(md["file"]) ??
		str(acpPaths.join(", "));
	const input = mdCommand ? undefined : withoutContent(md);
	const patterns = (request.patterns ?? []).filter((p) => typeof p === "string");
	const all = [
		...patterns,
		...(mdCommand ? [mdCommand] : []),
		...(mdPath ? [mdPath] : []),
		...acpPaths,
		...fileWords(input),
	];
	if (request.tool === "bash") return { command: mdCommand ?? patterns.join("\n"), all };
	return {
		path: mdPath ?? patterns.join(", "),
		all,
		...(mdCommand ? { command: mdCommand } : {}),
		...(input !== undefined && input !== null ? { input: JSON.stringify(input) } : {}),
	};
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
