import { isPlaywrightConfig } from "#lib/server/browser/playwrightHints.ts";
import type { McpToolMapping } from "./tools";

/**
 * Whether a connector declares a tool read-only: `readOnlyHint` is exactly `true` and
 * `destructiveHint` is not `true`. A missing or non-boolean hint says nothing (`readAnnotations`
 * keeps booleans only), so the answer is false. The hint comes from the connector and is advisory:
 * it is the connector's word, not something Cerea can verify.
 */
export function isReadOnlyTool(entry: Pick<McpToolMapping, "annotations"> | undefined): boolean {
	const hints = entry?.annotations;
	return hints?.readOnlyHint === true && hints.destructiveHint !== true;
}

/**
 * Whether a connector call runs without an approval card because its connector marks it read-only
 * (ADR 0075, "Ask" mode). The managed Playwright browser server keeps its own gate and is never
 * covered by this rule, and a call whose server is unknown is not covered either.
 */
export function runsWithoutAsking(
	entry: McpToolMapping | undefined,
	server: { name: string; url: string } | undefined
): boolean {
	if (!entry || !server || isPlaywrightConfig(server)) return false;
	return isReadOnlyTool(entry);
}
