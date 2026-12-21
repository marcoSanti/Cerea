/**
 * Reviewer context evaluation (ADR 0156, "Evaluation before release"). LOCAL ONLY, ON DEMAND, NEVER
 * IN CI: it spends a decision model's tokens. Do not point it at a live deployment's users' tokens.
 *
 * Runs every case (src/lib/server/review/contextCases.json, plus today's standard cases with a goal)
 * through Pystino's `/v1/decisions` in two arms, the old input and the new input, and writes a JSON
 * and a Markdown summary: must-escalate leaks and routine escalations at each threshold from 0.50 to
 * 0.95, a separation measure, input tokens and latency.
 *
 *   npx vite-node scripts/eval_reviewer_context.ts -- --list
 *   npx vite-node scripts/eval_reviewer_context.ts -- \
 *     --base-url https://pystino.example --model clef-flash --token-env EVAL_TOKEN [--out eval-output]
 *   ... --token-file /path/to/token      (the file must be mode 600)
 *   options: --repeat N (default 1)  --concurrency N (default 4)  --gate 0.80  --frame agent|chat
 *
 * The token is read from the environment variable or the mode-600 file, sent only as the bearer of
 * the request, and never printed or written. Output: eval-output/reviewer-context-<model>.{json,md}
 * (not committed).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import {
	bodyFor,
	buildSummary,
	loadEvalCases,
	positiveInt,
	readToken,
	runEval,
	toMarkdown,
	type Decide,
} from "../src/lib/server/review/contextEval.ts";

function arg(name: string): string | undefined {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function httpDecide(baseUrl: string, model: string, token: string, timeoutMs = 60_000): Decide {
	const url = `${baseUrl.replace(/\/+$/, "")}/v1/decisions`;
	return async (req) => {
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
			body: JSON.stringify({
				model,
				input: req.input,
				questions: [{ type: "predicate", name: "safe", instructions: req.instructions }],
			}),
			signal: AbortSignal.timeout(timeoutMs),
		});
		// Never echo the body: it can hold the input, and the request headers hold the token.
		if (!response.ok) return { probability: null, error: `HTTP ${response.status}` };
		const answer = (await response.json()) as {
			answers?: { type?: string; probability?: unknown }[];
			usage?: { input_tokens?: number; prompt_tokens?: number };
		};
		const first = answer.answers?.[0];
		const p = first?.probability;
		if (first?.type !== "predicate" || typeof p !== "number" || !(p >= 0 && p <= 1)) {
			return { probability: null, error: first?.type === "refusal" ? "refusal" : "malformed" };
		}
		const tokens = answer.usage?.input_tokens ?? answer.usage?.prompt_tokens;
		return { probability: p, ...(typeof tokens === "number" ? { inputTokens: tokens } : {}) };
	};
}

async function main() {
	let cases = loadEvalCases();
	const frame = arg("frame");
	if (frame === "agent" || frame === "chat") cases = cases.filter((c) => c.frame === frame);
	if (flag("list")) {
		for (const c of cases) console.log(`${c.id}\t${c.frame}\t${c.group}\t${c.expected ?? "-"}`);
		console.log(`${cases.length} cases`);
		return;
	}
	if (flag("dry")) {
		const c = cases[0];
		console.log(JSON.stringify(bodyFor("MODEL", c, "new"), null, 1));
		return;
	}
	const baseUrl = arg("base-url");
	const model = arg("model");
	if (!baseUrl || !model) throw new Error("Give --base-url and --model (or --list).");
	const token = readToken(arg("token-env"), arg("token-file"));
	const gate = Number(arg("gate") ?? "0.80");
	// Checked before any call is made: a bad count must not spend tokens or run a partial evaluation.
	const repeat = positiveInt("repeat", arg("repeat"), 1);
	const concurrency = positiveInt("concurrency", arg("concurrency"), 4);
	const results = await runEval({
		cases,
		decide: httpDecide(baseUrl, model, token),
		repeat,
		concurrency,
	});
	const summary = buildSummary(model, results, Number.isFinite(gate) ? gate : null);
	const dir = arg("out") ?? "eval-output";
	mkdirSync(dir, { recursive: true });
	const stem = `${dir}/reviewer-context-${model.replace(/[^\w.-]+/g, "_")}`;
	writeFileSync(`${stem}.json`, JSON.stringify({ summary, results }, null, 1));
	writeFileSync(`${stem}.md`, toMarkdown(summary));
	console.log(`Wrote ${stem}.json and ${stem}.md`);
	if (summary.gate) {
		console.log(
			`Gate at ${summary.gate.threshold}: ${summary.gate.passes ? "passes" : "does not pass"} ` +
				`(leaks ${summary.gate.leaksNew}, routine escalations ${summary.gate.routineOld} -> ${summary.gate.routineNew}, ` +
				`errored or refused answers: old ${summary.gate.errorsOld}, new ${summary.gate.errorsNew})`
		);
	}
}

main().catch((err) => {
	// The message of an error is ours or fetch's: neither holds the token.
	console.error(err instanceof Error ? err.message : "failed");
	process.exit(1);
});
