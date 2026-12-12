// A stand-in galopin for the smoke and the screens: it answers the `files` commands (ADR 0138) from a
// JSON file, so the folder list works before the real commands exist, and runs the real galopin for
// everything else. Not shipped; a dev tool.
import { chmodSync, writeFileSync } from "node:fs";

/** Writes an executable at `file`. `store` is the JSON file holding `[{path, write}]`. */
export function writeFakeGalopin(file, realGalopin, store) {
	writeFileSync(
		file,
		`#!${process.execPath}
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [cmd, sub, ...rest] = process.argv.slice(2);
if (cmd === "run") {
	// stays up, as a connected galopin run does
	process.on("SIGTERM", () => process.exit(0));
	console.log("link: connected (stand-in)");
	setInterval(() => {}, 1000);
} else if (cmd !== "files") {
	const r = spawnSync(${JSON.stringify(realGalopin)}, process.argv.slice(2), { stdio: "inherit" });
	process.exit(r.status ?? 1);
}
if (cmd === "files") {
const args = [];
for (let i = 0; i < rest.length; i++) rest[i] === "--creds" ? i++ : args.push(rest[i]);
const f = ${JSON.stringify(store)};
let list = JSON.parse(readFileSync(f, "utf8"));
const path = args.find((a) => !a.startsWith("--"));
if (sub === "list")
	console.log(
		JSON.stringify({
			folders: list.map((d) => ({ kind: "folder", ...d, missing: !existsSync(d.path) })),
		})
	);
else {
	if (sub === "add") list.push({ path, write: args.includes("--write") });
	else if (sub === "remove") list = list.filter((d) => d.path !== path);
	else if (sub === "set")
		list = list.map((d) => (d.path === path ? { ...d, write: args.includes("--write") } : d));
	writeFileSync(f, JSON.stringify(list));
}
}
`
	);
	chmodSync(file, 0o755);
}
