/** "Keep as its own session": the session leaves the chat that owns it, then the lists follow. */
import { detachAgent } from "#lib/codeApi.ts";
import { m } from "#lib/paraglide/messages.js";
import { refreshSessionChats } from "#lib/stores/codeSessionChats.svelte.ts";
import { error } from "#lib/stores/errors.ts";

export async function keepAsOwnSession(deviceId: string, sessionId: string): Promise<void> {
	try {
		await detachAgent(deviceId, sessionId);
	} catch (err) {
		console.error(err);
		error.set(err instanceof Error && err.message ? err.message : m["code.nav.keep_failed"]());
	}
	await refreshSessionChats();
}
