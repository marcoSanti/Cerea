/**
 * The folders the chat may use on this computer (ADR 0138), as galopin's `files` commands report
 * them. The list lives in the profile's galopin folder and is galopin's to change: the app only asks.
 * A galopin that predates the `files` commands answers an unknown command; that is `unsupported`,
 * and the panel says it needs a newer galopin instead of showing an empty list.
 */
import type { FilesResult, FolderEntry } from "../shared/ipc.ts";

export function parseFilesList(code: number | null, output: string): FilesResult {
	if (code === 0) {
		try {
			const j = JSON.parse(output) as { folders?: unknown };
			if (!Array.isArray(j.folders)) throw new Error("no folders");
			const folders: FolderEntry[] = [];
			for (const f of j.folders as Record<string, unknown>[]) {
				if (typeof f?.path !== "string" || !f.path) continue;
				folders.push({
					path: f.path,
					write: f.write === true,
					missing: f.missing === true,
					kind: f.kind === "workspace" ? "workspace" : "folder",
				});
			}
			return { state: "ok", folders };
		} catch {
			return { state: "error", message: "galopin's folder list could not be read." };
		}
	}
	if (/unknown command|unknown subcommand|unrecognized|usage:/i.test(output))
		return { state: "unsupported" };
	return {
		state: "error",
		message: output.trim().split("\n")[0] || "galopin could not list the folders.",
	};
}
