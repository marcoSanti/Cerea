// Checks a packaged app's resources directory, as electron-builder wrote it, and runs what is in it:
//   node scripts/check-packaged.mjs release/linux-unpacked/resources
//   node scripts/check-packaged.mjs release/mac-arm64/Cerea.app/Contents/Resources
// The smoke tests run unpackaged, so only a check of the package itself sees a file electron-builder
// dropped. (Until ADR 0144 it also checked the browser runtime and its playwright-core; the app no
// longer ships them: the browser is Playwright MCP, installed by galopin.)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { cereaVersion } from "./cerea-version.mjs";

const res = resolve(process.argv[2] ?? "");
assert.ok(
	process.argv[2] && existsSync(res),
	`usage: check-packaged.mjs RESOURCES_DIR (got ${res})`
);
const version = cereaVersion();
const node = join(res, "node", "bin", "node");
const galopin = join(res, "galopin", "galopin");

function mustExist(path) {
	assert.ok(existsSync(path), `missing from the package: ${path}`);
	console.log(`ok   ${path.slice(res.length + 1)}`);
}

function run(cmd, args, opts = {}) {
	const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 60_000, ...opts });
	if (r.status !== 0) {
		console.error(r.stdout, r.stderr, r.error ?? "");
		assert.fail(`${cmd} ${args.join(" ")} exited ${r.status}`);
	}
	return r.stdout;
}

mustExist(node);
mustExist(join(res, "node", ".node-sha256"));
mustExist(join(res, "node", "lib", "node_modules", "npm", "package.json"));
mustExist(galopin);

// The app and its galopin carry the Cerea version.
const galopinVersion = run(galopin, ["version"]).trim();
assert.equal(galopinVersion, version, "the packaged galopin does not report the Cerea version");
console.log(`ok   galopin version ${galopinVersion}`);
const asar = await import("@electron/asar");
const extractFile = asar.extractFile ?? asar.default.extractFile;
// The menu-bar icon ships inside app.asar (main.ts loads it from there): 40 x 18 pt, as a 1x and a 2x file.
for (const [file, scale] of [
	["trayTemplate.png", 1],
	["trayTemplate@2x.png", 2],
]) {
	const png = extractFile(join(res, "app.asar"), `build/${file}`);
	assert.equal(png.toString("ascii", 1, 4), "PNG", `build/${file} is not a PNG`);
	assert.equal(png.readUInt32BE(16), 40 * scale, `build/${file} is not ${40 * scale} px wide`);
	assert.equal(png.readUInt32BE(20), 18 * scale, `build/${file} is not ${18 * scale} px tall`);
	console.log(`ok   app.asar/build/${file} (menu-bar icon, ${40 * scale} x ${18 * scale} px)`);
}
const appVersion = JSON.parse(
	extractFile(join(res, "app.asar"), "package.json").toString()
).version;
assert.equal(
	appVersion,
	version,
	"the packaged app's package.json does not carry the Cerea version"
);
console.log(`ok   app version ${appVersion}`);
console.log(`packaged app checked: ${res}`);
