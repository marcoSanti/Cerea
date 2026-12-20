/** Connector names a `load_tools` result says are loaded (it writes each one's real name). */
export function loadedConnectorNames(text: string): string[] {
	const names: string[] = [];
	for (const match of text.matchAll(
		/^(?:Loaded (.+?)\. Its tools are available from now on:|(.+?) is already loaded:)/gm
	)) {
		names.push(match[1] ?? match[2]);
	}
	return names;
}

/** The names the model asked for, as the server reads them: a string splits on ",", then trim and drop empty. */
export function askedConnectorNames(raw: unknown): string[] {
	return (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [])
		.filter((n): n is string => typeof n === "string")
		.map((n) => n.trim())
		.filter(Boolean);
}

const LOADED_LINE = /^(?:Loaded .+?\. Its tools are available from now on:|.+? is already loaded:)/;

/** Whether the asked name is the real name or a prefix of it (asked at least 3 characters). */
const nameMatches = (asked: string, have: string, prefix: boolean) => {
	const want = asked.trim().toLowerCase();
	const name = have.trim().toLowerCase();
	return (
		want.length > 0 && (name === want || (prefix && want.length >= 3 && name.startsWith(want)))
	);
};

/**
 * For each asked name, whether the `load_tools` result says it loaded. The server writes one
 * line per asked name, in order, so with equal counts line i answers name i (this also covers
 * names given as a key). Otherwise it falls back to names, each loaded name going to at most one
 * asked name: exact matches first, then prefixes.
 */
export function loadedFlags(asked: string[], text: string): boolean[] {
	const lines = text.split("\n");
	if (lines.length === asked.length) return lines.map((line) => LOADED_LINE.test(line));
	const flags = asked.map(() => false);
	const free = loadedConnectorNames(text).map((name) => ({ name, used: false }));
	for (const prefix of [false, true]) {
		asked.forEach((want, i) => {
			if (flags[i]) return;
			const hit = free.find((f) => !f.used && nameMatches(want, f.name, prefix));
			if (hit) {
				hit.used = true;
				flags[i] = true;
			}
		});
	}
	return flags;
}
