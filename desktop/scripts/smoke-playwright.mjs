// Third smoke test (ADR 0144): the Playwright engine drives THIS app's own browser panel, through
// galopin's launcher, as a chat would. Run under xvfb: `npm run smoke`.
//
//   1. the app starts with a profile and writes its per-start endpoint file
//   2. the real galopin sets the engine up in connect mode (`browser setup/enable --engine playwright
//      --connect-file`), and mcp.json holds the launcher entry, never the endpoint
//   3. a chat-less MCP client starts the entry exactly as galopin would (command + args from mcp.json)
//      and drives navigate, snapshot and click on a local page; the page is a tab of the app's browser
//      and the Cerea window is not among the tabs
//   4. take-over: a call while the user drives fails saying so; hand-back and the same page works again
//   5. a connection with a wrong secret is refused
//
// It needs galopin built (`npm run galopin:build`, resources/galopin/galopin, or GALOPIN_BIN) and
// the network once, for `npm ci` of the pinned @playwright/mcp.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const root = join(import.meta.dirname, "..");
const rtDir = join(root, "..", "browser-runtime");
const rtRequire = createRequire(join(rtDir, "package.json"));
const { Client } = await import(rtRequire.resolve("@modelcontextprotocol/sdk/client/index.js"));
const { StdioClientTransport } = await import(
	rtRequire.resolve("@modelcontextprotocol/sdk/client/stdio.js")
);
const { chromium } = rtRequire("playwright-core");
const { startFixtures } = await import(join(rtDir, "test", "fixtures.ts"));

const galopin = process.env.GALOPIN_BIN ?? join(root, "resources", "galopin", "galopin");
if (!existsSync(galopin))
	throw new Error(`no galopin at ${galopin}: run \`npm run galopin:build\` first`);

const tmp = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "cerea-desktop-smoke-pw-"));
const home = join(tmp, "home");
const userData = join(tmp, "userdata");
// galopin's state directory is the app's galopin folder, where the app writes the endpoint file
const state = join(home, ".config", "galopin");
for (const d of [home, userData, state]) mkdirSync(d, { recursive: true });

const fake = http.createServer((req, res) => {
	const send = (t, b) => (res.setHeader("content-type", t), res.end(b));
	if (req.url === "/galopin/enroll.json")
		send(
			"application/json",
			JSON.stringify({
				issuer: "https://idp.example.org",
				gateway: "https://llm.example.org",
				clientId: "opencode-enrollment",
			})
		);
	else if (req.url === "/manifest.webmanifest")
		send("application/manifest+json", JSON.stringify({ name: "Smoke Cerea", icons: [] }));
	else send("text/html", "<!doctype html><title>Smoke Cerea page</title><h1>Hello</h1>");
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const address = `http://127.0.0.1:${fake.address().port}`;
writeFileSync(
	join(userData, "config.json"),
	JSON.stringify({ server: { address, origin: address, name: "Smoke Cerea" } })
);
const fx = await startFixtures();

const app = spawn(
	join(root, "node_modules", ".bin", "electron"),
	[".", "--no-sandbox", "--disable-gpu", "--force-device-scale-factor=1"],
	{
		cwd: root,
		env: {
			...process.env,
			HOME: home,
			XDG_CONFIG_HOME: join(home, ".config"),
			CEREA_DESKTOP_TEST: "1",
			CEREA_DESKTOP_USER_DATA: userData,
		},
		stdio: ["pipe", "pipe", "pipe"],
	}
);
let out = "";
let errOut = "";
app.stdout.on("data", (b) => (out += b));
app.stderr.on("data", (b) => (errOut += b));
async function hook(cmd, tag) {
	const before = out.length;
	app.stdin.write(cmd + "\n");
	if (!tag) return;
	const re = new RegExp(`${tag} (.*)\\n`);
	const start = Date.now();
	for (;;) {
		const m = re.exec(out.slice(before));
		if (m) return JSON.parse(m[1]);
		if (Date.now() - start > 15000) throw new Error(`no ${tag} answer`);
		await new Promise((r) => setTimeout(r, 100));
	}
}
async function until(read, ok, what, ms = 20_000) {
	const start = Date.now();
	for (;;) {
		const v = await read();
		if (ok(v)) return v;
		if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}
const step = (s) => console.log(`ok  ${s}`);
setTimeout(() => {
	console.error("SMOKE FAILED: no end after 8 minutes");
	process.exit(1);
}, 8 * 60_000).unref();

const galopinRun = (...args) => {
	const r = spawnSync(galopin, ["browser", ...args, "--state-dir", state], {
		encoding: "utf8",
		env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
	});
	assert.equal(r.status, 0, `galopin browser ${args.join(" ")}: ${r.stdout}${r.stderr}`);
	return r.stdout;
};

let failed;
let client;
try {
	const start = Date.now();
	let endpointFile;
	for (;;) {
		const m = /CEREA_DESKTOP_READY (.*)\n/.exec(out);
		if (m) {
			endpointFile = m[1];
			break;
		}
		if (Date.now() - start > 30000) throw new Error(`the app did not start\n${out}\n${errOut}`);
		await new Promise((r) => setTimeout(r, 100));
	}
	await new Promise((r) => setTimeout(r, 2500));
	const secret = readFileSync(endpointFile, "utf8").trim().split("/cdp/")[1];
	assert.ok(secret && secret.length >= 20, "the app wrote its per-start endpoint");
	assert.equal(dirname(endpointFile), state, "the endpoint file sits in galopin's state directory");
	writeFileSync(join(state, "mcp.json"), JSON.stringify({ mcpServers: {} }));
	step("the app started and wrote its per-start endpoint file");

	// 2. the real galopin, connect mode
	galopinRun("setup", "--engine", "playwright", "--connect-file", endpointFile);
	const enabled = galopinRun(
		"enable",
		"--engine",
		"playwright",
		"--mcp-config",
		join(state, "mcp.json")
	);
	assert.ok(
		!enabled.includes(secret) && !enabled.includes("/cdp/"),
		"enable never prints the endpoint"
	);
	const mcpText = readFileSync(join(state, "mcp.json"), "utf8");
	assert.ok(
		!mcpText.includes(secret) && !mcpText.includes("ws+unix"),
		"mcp.json never holds the endpoint"
	);
	const entry = JSON.parse(mcpText).mcpServers["cerea-playwright"];
	assert.deepEqual(entry.args.slice(0, 2), ["browser", "mcp-launch"]);
	assert.equal(entry.args[entry.args.indexOf("--connect-file") + 1], endpointFile);
	assert.ok(!JSON.parse(mcpText).mcpServers["cerea-browser"], "one driver: no cerea-browser entry");
	step(
		"galopin enabled the Playwright engine in connect mode; mcp.json holds the launcher, not the endpoint"
	);

	// 3. the chat-less client starts the entry as galopin would, and drives the app's browser
	client = new Client({ name: "smoke-pw", version: "1" });
	await client.connect(
		new StdioClientTransport({
			command: entry.command,
			args: entry.args,
			env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
			stderr: "pipe",
		})
	);
	const call = async (name, args = {}) => client.callTool({ name, arguments: args });
	const text = (r) => (r.content ?? []).map((c) => c.text ?? "").join("\n");
	const tools = (await client.listTools()).tools.map((t) => t.name);
	assert.ok(tools.includes("browser_navigate") && tools.includes("browser_snapshot"));
	const nav = await call("browser_navigate", { url: `${fx.base}/form` });
	assert.ok(!nav.isError, text(nav));
	const snap = await call("browser_snapshot");
	assert.ok(!snap.isError, text(snap));
	const save = /button "Save" \[ref=(e\d+)\]/.exec(text(snap));
	assert.ok(save, `a Save button in the snapshot:\n${text(snap)}`);
	const click = await call("browser_click", { target: save[1] });
	assert.ok(!click.isError, text(click));
	step("Playwright MCP navigated, took a snapshot and clicked through the bridge");

	const tabs = await hook("tabs", "TABS");
	assert.ok(
		tabs.some((t) => t.url.startsWith(fx.base)),
		`the page is a tab of the app's own browser: ${JSON.stringify(tabs)}`
	);
	assert.ok(!tabs.some((t) => t.url.startsWith(address)), "the Cerea window is not among the tabs");
	const listed = text(await call("browser_tabs", { action: "list" }));
	assert.ok(!listed.includes(address), "Playwright does not see the Cerea window");
	const pnl = await hook("panel", "PANEL");
	assert.equal(pnl.open, true, "the panel opened for Playwright's task, as for ours");
	assert.equal(pnl.working, true, "and shows the browser at work");
	step(
		"the page is a tab of the app's own browser, the panel is open and working, the Cerea window is unreachable"
	);

	// 4. take-over and hand-back
	await hook("control user");
	await new Promise((r) => setTimeout(r, 500));
	const during = await call("browser_navigate", { url: `${fx.base}/staff` }).catch((e) => ({
		isError: true,
		content: [{ text: String(e.message ?? e) }],
	}));
	assert.ok(during.isError, `a call while the user drives fails: ${text(during)}`);
	assert.match(text(during), /taken over/i, "and says the user has taken over the browser");
	step(
		`a call during take-over fails saying so: ${text(during).replace(/\s+/g, " ").slice(0, 120)}`
	);
	await hook("control agent");
	await new Promise((r) => setTimeout(r, 800));
	const back = await until(
		async () => call("browser_navigate", { url: `${fx.base}/title?t=after-handback` }),
		(r) => !r.isError,
		"Playwright to work again after the hand-back",
		30_000
	);
	assert.ok(!back.isError, text(back));
	const tabsAfter = await hook("tabs", "TABS");
	assert.ok(
		tabsAfter.some((t) => t.url.includes("after-handback")),
		"the same browser shows the new page"
	);
	step("after the hand-back Playwright drives the app's browser again");

	// 5. a wrong secret is refused
	const bad = readFileSync(endpointFile, "utf8").trim().replace(secret, "A".repeat(secret.length));
	await assert.rejects(chromium.connectOverCDP(bad, { timeout: 5000 }));
	step("a connection with the wrong secret is refused");

	// the secret never reached the app's log or galopin's output
	assert.ok(!out.includes(secret) && !errOut.includes(secret), "the app never logs the secret");
} catch (e) {
	failed = e;
} finally {
	await client?.close().catch(() => {});
	app.kill("SIGTERM");
	setTimeout(() => app.kill("SIGKILL"), 5000).unref();
	fake.close();
	await fx.close?.();
}
if (failed) {
	console.error("SMOKE FAILED:", failed);
	console.error(out.slice(-3000), errOut.slice(-2000));
	process.exit(1);
}
console.log("playwright smoke: all steps passed");
process.exit(0);
