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

/**
 * Whether the connector the model asked for is among those loaded. Mirrors the server's
 * lookup: the exact name, or a prefix of it when the asked name is at least 3 characters.
 */
export function wasLoaded(asked: string, loadedNames: string[]): boolean {
	const want = asked.trim().toLowerCase();
	if (!want) return false;
	return loadedNames.some((name) => {
		const have = name.trim().toLowerCase();
		return have === want || (want.length >= 3 && have.startsWith(want));
	});
}
