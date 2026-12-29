/**
 * What an ask's metadata says will run, where, and on which files. opencode's asks carry it at the
 * top; an ACP engine's (Vibe, goose) under `acp`. Pure, for the cards and the reviewer alike.
 */
type Metadata = Record<string, unknown>;

export const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

const isRecord = (v: unknown): v is Metadata =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const acpOf = (metadata: Metadata): Metadata => (isRecord(metadata.acp) ? metadata.acp : {});

export const acpCommandOf = (metadata: Metadata) => str(acpOf(metadata).command);
export const acpKindOf = (metadata: Metadata) => str(acpOf(metadata).kind);

export function commandOf(metadata: Metadata): string | undefined {
	return str(metadata.command) ?? acpCommandOf(metadata);
}

/** The files an ACP engine's ask names, each once. */
export function acpPathsOf(metadata: Metadata): string[] {
	const { paths } = acpOf(metadata);
	return Array.isArray(paths) ? [...new Set(paths.flatMap((p) => str(p) ?? []))] : [];
}

/** The arguments of an ACP engine's call that runs no command, as the call has them. */
export const acpInputOf = (metadata: Metadata): unknown => acpOf(metadata).input;

const acpInputText = (metadata: Metadata, name: string): string | undefined => {
	const input = acpInputOf(metadata);
	return isRecord(input) ? str(input[name]) : undefined;
};
export const urlOf = (metadata: Metadata) => str(metadata.url) ?? acpInputText(metadata, "url");
/** The search a call makes, unless it names an address too, which matters more. */
export function queryOf(metadata: Metadata): string | undefined {
	const input = acpInputOf(metadata);
	if (isRecord(input) && "url" in input) return undefined;
	return str(metadata.query) ?? acpInputText(metadata, "query");
}

/** Every text in a value, names included. */
export function textsIn(value: unknown): string[] {
	if (typeof value === "string") return value ? [value] : [];
	if (Array.isArray(value)) return value.flatMap(textsIn);
	return isRecord(value) ? Object.entries(value).flatMap(([k, v]) => [k, ...textsIn(v)]) : [];
}

/**
 * The arguments to show for an ask that is not a command: an ACP call's own, or the metadata whole
 * when it says anything they do not.
 */
export function shownArguments(metadata: Metadata): Metadata {
	const { input, paths = [] } = acpOf(metadata);
	const known = ["kind", "input", "paths"];
	const more =
		Object.entries(metadata).some(
			([name, value]) =>
				name !== "acp" && !(name === "query" && value === acpInputText(metadata, "query"))
		) || Object.keys(acpOf(metadata)).some((name) => !known.includes(name));
	if (more || !isRecord(input) || !Array.isArray(paths)) return metadata;
	const named = textsIn(input);
	return paths.every((path) => named.includes(path)) ? input : metadata;
}

/** The one file an ACP engine's ask names, or `undefined` when it names several or an odd one. */
export function acpOnlyPathOf(metadata: Metadata): string | undefined {
	const { paths } = acpOf(metadata);
	const [path, ...more] = acpPathsOf(metadata);
	return more.length === 0 && Array.isArray(paths) && paths.every(str) ? path : undefined;
}

/**
 * Where the shell tool was asked to run (galopin's `workdir`/`cwd`, under `acp` for an ACP engine),
 * or `undefined`. Values that differ are all kept: one of them is where it runs.
 */
export function workingDirOf(metadata: Metadata): string | undefined {
	const acp = acpOf(metadata);
	const found = [metadata.workdir, metadata.cwd, acp.workdir, acp.cwd]
		.filter((v) => v !== undefined && v !== null && v !== "")
		.map(asText);
	return found.length ? [...new Set(found)].join("\n") : undefined;
}

const asText = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));
const listed = (v: unknown): string => (Array.isArray(v) ? v.map(asText).join("\n") : asText(v));

const isSet = (v: unknown) =>
	v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);

/** Keys with a place of their own on the card, or that change nothing (`kind`, `galopinTool`). */
const SHOWN = new Set(["acp", "command", "workdir", "cwd", "galopinTool"]);
const ACP_SHOWN = new Set(["kind", "command", "workdir", "cwd", "paths", "env"]);

/**
 * What an ACP engine's command ask carries besides the command and its folder, so that a card
 * showing the command alone leaves nothing out. The variables are left out only where the command
 * already starts by setting them, as galopin writes it. A key not known here is kept as it is.
 */
export function besidesCommand(metadata: Metadata): {
	files?: string;
	variables?: string;
	other: { name: string; value: string }[];
} {
	if (metadata.acp === undefined) return { other: [] };
	const { command, paths, env } = acpOf(metadata);
	const inCommand =
		Array.isArray(env) &&
		env.every(str) &&
		typeof command === "string" &&
		command.startsWith(`export ${env.join(" ")}; `);
	const other = [
		...Object.entries(metadata).filter(([name]) => !SHOWN.has(name)),
		...Object.entries(acpOf(metadata)).filter(([name]) => !ACP_SHOWN.has(name)),
		...(isRecord(metadata.acp) ? [] : [["acp", metadata.acp] as const]),
		// Two commands, or one that is not text: the card shows the first that is.
		...[metadata.command, command]
			.filter((c) => c !== commandOf(metadata))
			.map((c) => ["command", c] as const),
	];
	return {
		...(isSet(paths) ? { files: listed(paths) } : {}),
		...(isSet(env) && !inCommand ? { variables: listed(env) } : {}),
		other: other
			.filter(([, value]) => isSet(value))
			.map(([name, value]) => ({ name, value: listed(value) })),
	};
}
