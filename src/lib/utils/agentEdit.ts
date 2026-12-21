import { m } from "#lib/paraglide/messages.js";
import { agentEditKindOf, AGENT_COPY_TEXT_MAX } from "#lib/utils/agentCopy.ts";
import type { AgentEditKind } from "#lib/utils/agentCopy.ts";
import type { AgentArtifact, EditFailure } from "#lib/utils/agentArtifactsApi.ts";

/**
 * What the artifact panel asks of the agent view to edit a file an agent showed and write it back
 * to the computer (ADR 0150 item 4). The panel keeps the chat's editors (the Markdown editor, the
 * table grid); this is the other end of their save, in place of the chat's artifact-edit protocol.
 */
export interface AgentEditHooks {
	/**
	 * What the version open (1-based) is edited as, or null when Edit is not offered: it must be
	 * the newest version and a copy Cerea holds, a kind that is edited, and the computer must
	 * allow writing files (the deployment's switch, galopin and the machine's policy).
	 */
	canEdit(identifier: string, version: number): AgentEditKind | null;
	/**
	 * Write the whole file as edited; `session` is the editor's own, the same for every save of one
	 * editing session. Resolves when the write landed and the new version is in the list; throws an
	 * `AgentEditRefused` when it did not (the editor stays open with the user's changes).
	 */
	save(identifier: string, content: string, session: string): Promise<void>;
	/** Read the file as it is on the computer now (after a conflict): it opens as the newest version. */
	reload(identifier: string): Promise<void>;
}

export class AgentEditRefused extends Error {
	constructor(readonly reason: EditFailure) {
		super(reason);
		this.name = "AgentEditRefused";
	}
}

/** What a refused save says, in plain words (nothing is queued, nothing is overwritten). */
export function agentEditMessage(reason: EditFailure): string {
	switch (reason) {
		case "conflict":
			return m["code.present.edit.conflict"]();
		case "offline":
			return m["code.present.edit.offline"]();
		case "disabled":
			return m["code.present.edit.disabled"]();
		case "secret":
			return m["code.present.edit.secret"]();
		case "too_large":
			return m["code.present.edit.too_large"]({ size: AGENT_COPY_TEXT_MAX / (1024 * 1024) });
		case "cap":
			return m["code.present.edit.cap"]();
		case "unsupported":
			return m["code.present.edit.unsupported"]();
		default:
			return m["code.present.edit.failed"]();
	}
}

/**
 * Whether the version open of a shown file is edited, and as what (ADR 0150 item 4). The kind
 * comes from the path. It must be the newest copy Cerea holds, with the revision that guards the
 * write, and no later version after the copies: the "current file" read from the computer has no
 * copy to guard a write with. `writable` is the gate on writing files at all (the deployment's
 * switch, galopin implementing it and the machine's policy: `fileSaveBlock`).
 */
export function agentEditKindFor(input: {
	path: string;
	/** 1-based, as the panel numbers versions: the copies first, then the computer's current file. */
	versionNumber: number;
	copy: AgentArtifact | undefined;
	/** How many versions the panel lists for the file. */
	listed: number;
	writable: boolean;
}): AgentEditKind | null {
	if (!input.writable) return null;
	const kind = agentEditKindOf(input.path);
	const { copy } = input;
	if (!kind || !copy || input.versionNumber !== copy.versions.length) return null;
	if (input.listed !== copy.versions.length) return null;
	return copy.versions[input.versionNumber - 1]?.revision ? kind : null;
}
