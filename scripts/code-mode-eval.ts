/**
 * Code mode evaluation (ADR 0141, C287): does code mode cut round trips and tokens, and does the
 * model choose it when it should? LOCAL ONLY, ON DEMAND, NEVER IN CI: it spends a real model's tokens.
 *
 * Two arms on the same cases and the same fake tracker connector (`codeModeEval/cases.ts`):
 *   off  the model has the connector's tools only (what `CHAT_CODE_MODE=false` offers);
 *   on   the same tools plus `execute_code` with the real code-mode sentence, and a `tools` module whose
 *        calls reach the same connector.
 * The model's side is measured as the chat shows it. The sandbox and the bridge are NOT in the loop: code
 * runs in a local Python process, so wall-clock here excludes the file transport's real latency (the
 * sandbox side is ~20 ms per call; the chat/manager side is measured on a real stack, not here).
 *
 *   node scripts/code-mode-eval.ts --list
 *   OPENAI_BASE_URL=... OPENAI_API_KEY=... MODEL=... REPEAT=5 node scripts/code-mode-eval.ts
 *   ARMS=on CASE=bulk-assignees ...          # one arm, one case
 *
 * The key comes from the environment (or `.env.local`), is never printed, and is not written to the
 * output. Output: a table per arm and case, and eval-output/code-mode-<model>.json with every transcript.
 * Compare the arms on the same model; compare models only in their own columns.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { CODE_MODE_SENTENCE } from "../src/lib/server/textGeneration/builtinTools/codeModePrompt.ts";
import { CASES, TOOLS, callTool } from "../src/lib/server/textGeneration/codeModeEval/cases.ts";

const MAX_STEPS = 12;
const PY_TIMEOUT_MS = 60_000;
const MAX_TOOL_CHARS = 20_000;

function envFile(): Record<string, string> {
	const out: Record<string, string> = {};
	if (!existsSync(".env.local")) return out;
	for (const line of readFileSync(".env.local", "utf8").split("\n")) {
		const i = line.indexOf("=");
		if (i < 0 || line.trim().startsWith("#")) continue;
		out[line.slice(0, i).trim()] = line
			.slice(i + 1)
			.trim()
			.replace(/^"|"$/g, "");
	}
	return out;
}

type Message = Record<string, unknown>;
type Usage = { prompt_tokens?: number; completion_tokens?: number };

const toolDefs = (withCode: boolean) => [
	...TOOLS.map((t) => ({
		type: "function",
		function: { name: t.name, description: t.description, parameters: t.parameters },
	})),
	...(withCode
		? [
				{
					type: "function",
					function: {
						name: "execute_code",
						description:
							"Run Python in a sandbox with no network. Use print() for the output you want to see." +
							CODE_MODE_SENTENCE,
						parameters: {
							type: "object",
							properties: { code: { type: "string", description: "Complete, runnable Python." } },
							required: ["code"],
						},
					},
				},
			]
		: []),
];

/** The `tools` module the code sees, backed by an HTTP call to this process (the connector). */
const PRELUDE = (port: number) => `
import json, sys, types, urllib.request
_m = types.ModuleType("tools")
class ToolError(Exception): pass
for _n in ("ToolDeclined", "ToolRefused", "ToolLimit", "ToolsUnavailable"):
    setattr(_m, _n, type(_n, (ToolError,), {}))
_m.ToolError = ToolError
def _rpc(op, name=None, args=None):
    req = urllib.request.Request("http://127.0.0.1:${port}/", json.dumps({"op": op, "name": name, "arguments": args or {}}).encode())
    return json.loads(urllib.request.urlopen(req, timeout=30).read())
def _call(name, **arguments):
    r = _rpc("call", name, arguments)
    if not r.get("ok"): raise ToolError(r.get("error", "failed"))
    t = r["text"]
    try: return json.loads(t)
    except Exception: return t
async def _acall(name, **arguments): return _call(name, **arguments)
_m.call = _call
_m.acall = _acall
_m.list = lambda: _rpc("list")["tools"]
sys.modules["tools"] = _m
tools = _m
`;

function runPython(code: string, port: number): Promise<string> {
	return new Promise((resolve) => {
		const child = spawn("python3", ["-I", "-c", PRELUDE(port) + "\n" + code], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		const grab = (b: Buffer) => (out += b.toString());
		child.stdout.on("data", grab);
		child.stderr.on("data", grab);
		const timer = setTimeout(() => child.kill("SIGKILL"), PY_TIMEOUT_MS);
		child.on("close", (exit) => {
			clearTimeout(timer);
			resolve(exit === 0 ? out : `${out}\n[exit ${exit}]`);
		});
	});
}

type Run = {
	arm: "off" | "on";
	caseId: string;
	prefer: "code" | "plain";
	steps: number;
	promptTokens: number;
	completionTokens: number;
	ms: number;
	toolCalls: number;
	nestedCalls: number;
	usedCode: boolean;
	correct: boolean;
	finished: boolean;
	answer: string;
	error?: string;
};

async function runCase(
	base: string,
	key: string,
	model: string,
	arm: "off" | "on",
	c: (typeof CASES)[number]
): Promise<Run> {
	let nested = 0;
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (d) => (body += d));
		req.on("end", () => {
			const r = JSON.parse(body) as {
				op: string;
				name?: string;
				arguments?: Record<string, unknown>;
			};
			res.setHeader("Content-Type", "application/json");
			if (r.op === "list") return void res.end(JSON.stringify({ tools: TOOLS }));
			nested += 1;
			res.end(JSON.stringify({ ok: true, text: callTool(String(r.name), r.arguments ?? {}) }));
		});
	});
	await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
	const port = (server.address() as { port: number }).port;

	const run: Run = {
		arm,
		caseId: c.id,
		prefer: c.prefer,
		steps: 0,
		promptTokens: 0,
		completionTokens: 0,
		ms: 0,
		toolCalls: 0,
		nestedCalls: 0,
		usedCode: false,
		correct: false,
		finished: false,
		answer: "",
	};
	const t0 = Date.now();
	const messages: Message[] = [
		{
			role: "system",
			content:
				"You are a helpful assistant in a chat app with a tracker connector. Use its tools to answer. Be brief.",
		},
		{ role: "user", content: c.prompt },
	];
	try {
		for (let i = 0; i < MAX_STEPS; i++) {
			const res = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
				body: JSON.stringify({
					model,
					messages,
					tools: toolDefs(arm === "on"),
					tool_choice: "auto",
					max_tokens: 8000,
					temperature: 0,
				}),
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
			const json = (await res.json()) as {
				usage?: Usage;
				choices?: Array<{
					message?: {
						content?: string;
						tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
					};
				}>;
			};
			run.steps += 1;
			run.promptTokens += json.usage?.prompt_tokens ?? 0;
			run.completionTokens += json.usage?.completion_tokens ?? 0;
			const msg = json.choices?.[0]?.message ?? {};
			const calls = msg.tool_calls ?? [];
			if (calls.length === 0) {
				run.answer = msg.content ?? "";
				run.finished = true;
				break;
			}
			messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
			for (const tc of calls) {
				let args: Record<string, unknown> = {};
				try {
					args = JSON.parse(tc.function.arguments || "{}");
				} catch {
					/* recorded as a call with no arguments */
				}
				let result: string;
				if (tc.function.name === "execute_code" && arm === "on") {
					run.usedCode = true;
					run.toolCalls += 1;
					result = await runPython(String(args.code ?? ""), port);
				} else {
					run.toolCalls += 1;
					result = callTool(tc.function.name, args);
				}
				messages.push({
					role: "tool",
					tool_call_id: tc.id,
					content:
						result.length > MAX_TOOL_CHARS ? result.slice(0, MAX_TOOL_CHARS) + "\n[cut]" : result,
				});
			}
		}
		run.correct = run.finished && c.check(run.answer);
	} catch (e) {
		run.error = e instanceof Error ? e.message : String(e);
	} finally {
		run.ms = Date.now() - t0;
		run.nestedCalls = nested;
		server.close();
	}
	return run;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function report(runs: Run[]) {
	const rows: string[] = [
		"case".padEnd(18) +
			"arm".padEnd(5) +
			"n".padStart(3) +
			"correct".padStart(9) +
			"steps".padStart(7) +
			"prompt tok".padStart(12) +
			"compl tok".padStart(11) +
			"s".padStart(7) +
			"used code".padStart(11) +
			"tool calls".padStart(12),
	];
	for (const id of [...new Set(runs.map((r) => r.caseId))]) {
		for (const arm of ["off", "on"] as const) {
			const rs = runs.filter((r) => r.caseId === id && r.arm === arm);
			if (!rs.length) continue;
			rows.push(
				id.padEnd(18) +
					arm.padEnd(5) +
					String(rs.length).padStart(3) +
					`${rs.filter((r) => r.correct).length}/${rs.length}`.padStart(9) +
					mean(rs.map((r) => r.steps))
						.toFixed(1)
						.padStart(7) +
					Math.round(mean(rs.map((r) => r.promptTokens)))
						.toString()
						.padStart(12) +
					Math.round(mean(rs.map((r) => r.completionTokens)))
						.toString()
						.padStart(11) +
					(mean(rs.map((r) => r.ms)) / 1000).toFixed(1).padStart(7) +
					`${rs.filter((r) => r.usedCode).length}/${rs.length}`.padStart(11) +
					mean(rs.map((r) => r.toolCalls + r.nestedCalls))
						.toFixed(1)
						.padStart(12)
			);
		}
	}
	console.log(rows.join("\n"));
	const on = runs.filter((r) => r.arm === "on");
	const should = on.filter((r) => r.prefer === "code");
	const shouldnt = on.filter((r) => r.prefer === "plain");
	console.log(
		`\nChose code mode where it should: ${should.filter((r) => r.usedCode).length}/${should.length}` +
			`; used it where a plain call was enough: ${shouldnt.filter((r) => r.usedCode).length}/${shouldnt.length}`
	);
	const errors = runs.filter((r) => r.error);
	if (errors.length) console.log(`${errors.length} runs failed: ${errors[0].error}`);
}

async function main() {
	if (process.argv.includes("--list")) {
		for (const c of CASES) console.log(`${c.id.padEnd(18)} ${c.prefer.padEnd(6)} ${c.prompt}`);
		return;
	}
	const env = { ...envFile(), ...process.env };
	const base = env.OPENAI_BASE_URL;
	const key = env.OPENAI_API_KEY;
	const model = env.MODEL;
	if (!base || !key || !model) {
		console.error("Set OPENAI_BASE_URL, OPENAI_API_KEY and MODEL (or put them in .env.local).");
		process.exit(2);
	}
	const only = env.CASE?.split(",").filter(Boolean);
	const arms = (env.ARMS?.split(",").filter(Boolean) ?? ["off", "on"]) as Array<"off" | "on">;
	const repeat = Math.max(1, Number(env.REPEAT ?? 3));
	const runs: Run[] = [];
	for (const c of CASES.filter((x) => !only || only.includes(x.id))) {
		for (let n = 0; n < repeat; n++) {
			for (const arm of arms) {
				const r = await runCase(base, key, model, arm, c);
				runs.push(r);
				process.stderr.write(`${c.id} ${arm} #${n + 1}: ${r.correct ? "ok" : "miss"}\n`);
			}
		}
	}
	report(runs);
	mkdirSync("eval-output", { recursive: true });
	const file = `eval-output/code-mode-${model.replace(/[^\w.-]+/g, "_")}.json`;
	writeFileSync(file, JSON.stringify({ model, repeat, runs }, null, 2));
	console.log(`\nTranscripts: ${file}`);
}

await main();
