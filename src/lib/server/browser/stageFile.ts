/**
 * Putting one conversation file on a computer for a browser tool that takes a path (ADR 0144):
 * Playwright's `browser_file_upload` and `browser_drop` name files on the machine, and there is
 * no Playwright tool to put one there. galopin's `browser.stage` op (PROTOCOL.md §10.7) writes it
 * to a private folder of its browser state; `browser.unstage` removes it.
 *
 * The bytes cross only after the user approved, in chunks of at most `FILE_CHUNK_BYTES` on the
 * machine link, never in the approval, the stored call or anything the model reads. The machine
 * checks the size and sha256 it was told, so a file that did not arrive intact is never offered.
 */

import { randomBytes } from "node:crypto";
import { FILE_CHUNK_BYTES } from "./contract";

/** The two ops, as `MachineLink` offers them. */
export interface StageLink {
	browserStage(args: {
		id: string;
		name: string;
		size: number;
		sha256: string;
		offset: number;
		data: string;
	}): Promise<{ received: number; complete: boolean; path?: string }>;
	browserStageShared(args: {
		id: string;
		path: string;
	}): Promise<{ received: number; complete: boolean; path?: string }>;
	browserUnstage(args: { id: string }): Promise<{ removed: boolean }>;
}

export interface StagedFile {
	/** Where the file is on the machine, for the call's `paths`. */
	path: string;
	/** Removes it from the machine; never throws, safe to call twice. */
	release(): Promise<void>;
}

export interface FileToStage {
	name: string;
	bytes: Buffer;
	sha256: string;
}

export class StageError extends Error {}

export async function stageFile(
	link: StageLink,
	file: FileToStage,
	signal?: AbortSignal
): Promise<StagedFile> {
	const id = randomBytes(16).toString("hex");
	const release = async () => {
		await link.browserUnstage({ id }).catch(() => undefined);
	};
	try {
		let offset = 0;
		let path: string | undefined;
		do {
			if (signal?.aborted) throw new StageError("Aborted by user");
			const part = file.bytes.subarray(offset, offset + FILE_CHUNK_BYTES);
			const res = await link.browserStage({
				id,
				name: file.name,
				size: file.bytes.length,
				sha256: file.sha256,
				offset,
				data: part.toString("base64"),
			});
			offset += part.length;
			if (res.received !== offset) {
				throw new StageError("the computer did not receive the file in order");
			}
			if (res.complete) path = res.path;
		} while (offset < file.bytes.length);
		if (!path) throw new StageError("the computer did not take the whole file");
		return { path, release };
	} catch (err) {
		await release();
		throw err;
	}
}

/**
 * A file of a folder the user shares, copied by galopin into a stage on the same computer: no
 * bytes cross the link, and the machine applies the shared-folder rules (inside a shared folder,
 * no dot names, nothing on the deny list, no link out) again. Every file Playwright is given is
 * one of these stages, never the shared file itself.
 */
export async function stageShared(link: StageLink, path: string): Promise<StagedFile> {
	const id = randomBytes(16).toString("hex");
	const release = async () => {
		await link.browserUnstage({ id }).catch(() => undefined);
	};
	try {
		const res = await link.browserStageShared({ id, path });
		if (!res.complete || !res.path) throw new StageError("the computer did not stage the file");
		return { path: res.path, release };
	} catch (err) {
		await release();
		throw err;
	}
}
