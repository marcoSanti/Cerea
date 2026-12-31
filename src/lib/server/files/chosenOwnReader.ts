/**
 * The one rule for a stored document reader choice, a user's or a knowledge base's: only a reader
 * of their own provider counts. Anything else (a reader of the deployment's, chosen before this
 * rule, or nothing) is the default, so it follows the administrator's choice.
 */
import { isOwnModelId } from "#lib/utils/ownModel.ts";

export function ownReader(stored: string | null | undefined): string | null {
	const name = stored?.trim();
	return name && isOwnModelId(name) ? name : null;
}
