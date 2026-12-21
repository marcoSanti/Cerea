/**
 * A call's outcome as an MCP tool result, and back (ADR 0166, Decision 4).
 *
 * - Text is a `text` content block; structured content is `structuredContent` when it is an object
 *   (the MCP rule) and otherwise rides in `_meta` under `STRUCTURED_META`, so a tool that returned a
 *   list still returns it to the code that called it.
 * - A failure is `isError: true` with the message as text, and the kind the code mode `tools` module
 *   raises as its exception class in `_meta` under `KIND_META`.
 *
 * `sandbox/exec-image/cerea_tools.py` reads the same keys; change both together.
 */
import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import type { RunToolFailureKind, RunToolOutcome, RunToolView } from "./outcome.ts";

export const KIND_META = "cerea/kind";
export const STRUCTURED_META = "cerea/structured";
export const NO_PARAMETERS_META = "cerea/noParameters";

const KINDS: readonly RunToolFailureKind[] = [
	"unavailable",
	"refused",
	"declined",
	"limit",
	"failed",
];

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function encodeOutcome(outcome: RunToolOutcome): CallToolResult {
	if (!outcome.ok) {
		return {
			isError: true,
			content: [{ type: "text", text: outcome.error }],
			_meta: { [KIND_META]: outcome.kind },
		};
	}
	const content: CallToolResult["content"] = [{ type: "text", text: outcome.text }];
	if (outcome.structured === undefined || outcome.structured === null) return { content };
	if (isObject(outcome.structured)) {
		return { content, structuredContent: outcome.structured };
	}
	return { content, _meta: { [STRUCTURED_META]: outcome.structured } };
}

export function decodeResult(result: CallToolResult): RunToolOutcome {
	const text = (result.content ?? [])
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("");
	if (result.isError) {
		const kind = result._meta?.[KIND_META];
		return {
			ok: false,
			kind: KINDS.includes(kind as RunToolFailureKind) ? (kind as RunToolFailureKind) : "failed",
			error: text || "the call failed",
		};
	}
	const structured =
		result.structuredContent !== undefined
			? result.structuredContent
			: result._meta?.[STRUCTURED_META];
	return { ok: true, text, ...(structured !== undefined ? { structured } : {}) };
}

export function encodeTool(view: RunToolView): Tool {
	const schema = isObject(view.parameters) ? view.parameters : undefined;
	return {
		name: view.name,
		...(view.description ? { description: view.description } : {}),
		inputSchema: { type: "object", ...schema },
		...(view.parameters === undefined ? { _meta: { [NO_PARAMETERS_META]: true } } : {}),
	} as Tool;
}

export function decodeTool(tool: Tool): RunToolView {
	return {
		name: tool.name,
		...(tool.description ? { description: tool.description } : {}),
		...(tool._meta?.[NO_PARAMETERS_META] ? {} : { parameters: tool.inputSchema }),
	};
}
