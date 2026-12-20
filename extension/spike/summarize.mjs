// Reads results/run.json (written by harness.mjs) and prints the numbers the report uses:
// median ms per tool and delay, round trips over the extension link, and the sequential depth
// (extra milliseconds per ms of RTT: how many dependent round trips the action needs).
import fs from "node:fs";
const r = JSON.parse(fs.readFileSync(new URL("./results/run.json", import.meta.url)));
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const tools = [...new Set(r.results.map((x) => x.tool))];
console.log(
	"| Tool | " +
		r.delays.map((d) => `${d} ms (RTT ${2 * d})`).join(" | ") +
		" | round trips, steady (median/max) | sequential depth |"
);
console.log("| --- | " + r.delays.map(() => "---").join(" | ") + " | --- | --- |");
for (const t of tools) {
	const by = (d) => r.results.filter((x) => x.tool === t && x.delay === d);
	const cells = r.delays.map(
		(d) =>
			`${Math.round(med(by(d).map((x) => x.ms)))} / ${Math.round(Math.max(...by(d).map((x) => x.ms)))}`
	);
	const last = r.delays[r.delays.length - 1];
	const depth = last
		? (med(by(last).map((x) => x.ms)) - med(by(0).map((x) => x.ms))) / (2 * last)
		: NaN;
	const rts = by(last).map((x) => x.extRoundTrips);
	console.log(
		`| ${t} | ${cells.join(" | ")} | ${med(rts)} / ${Math.max(...rts)} | ${depth.toFixed(1)} |`
	);
}
