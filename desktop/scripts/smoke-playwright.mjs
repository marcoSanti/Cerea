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
import { basename, dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { WebSocket } from "ws";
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

	// 6. downloads: the file lands in playwright-out (as Playwright reports it), not in a save dialog
	// or ~/Downloads, and galopin's read_download serves it (size, sha256, bytes) and refuses non-names
	const pwOut = join(state, "browser", "playwright-out");
	const dl = await call("browser_navigate", { url: `${fx.base}/downloads` });
	assert.ok(!dl.isError, text(dl));
	const dlSnap = text(await call("browser_snapshot"));
	const link = /link "Report \(CSV\)" \[ref=(\w+)\]/.exec(dlSnap);
	assert.ok(link, `a download link in the snapshot:\n${dlSnap}`);
	const dlClick = await call("browser_click", { target: link[1] });
	const dlText = text(dlClick);
	assert.ok(!dlClick.isError, dlText);
	let dlPath;
	const dlRe = /Downloaded file report\.csv to "?([^"\n]+?)"?\s*$/m;
	await until(
		async () => {
			const t = dlRe.exec(dlText) ? dlText : text(await call("browser_snapshot"));
			return dlRe.exec(t)?.[1];
		},
		(v) => (dlPath = v),
		"Playwright to report the finished download",
		20_000
	);
	// Playwright prints it relative to its working directory (the app's, ../..): resolve like it
	const reported = dlPath;
	dlPath = resolve(root, dlPath);
	assert.ok(
		dlPath.startsWith(pwOut + "/") && existsSync(dlPath),
		`the download is inside playwright-out: ${reported} -> ${dlPath}`
	);
	const expectBytes = Buffer.from("a,b\n1,2\n");
	assert.deepEqual(readFileSync(dlPath), expectBytes, "the downloaded bytes are the page's");
	assert.ok(!existsSync(join(home, "Downloads")), "nothing went to ~/Downloads");
	step(
		`a download landed in playwright-out as Playwright reports it: ${dlPath.slice(pwOut.length)}`
	);
	// the file served by read_download is the one in the output folder (cerea-files is a link-served
	// builtin, so it is read through the filesconn test entry point against this real folder)
	const goRun = spawnSync(
		"go",
		["test", "-count=1", "-run", "TestSmokeReadDownload", "./internal/filesconn/"],
		{
			cwd: join(root, "..", "agent"),
			encoding: "utf8",
			env: {
				...process.env,
				CEREA_SMOKE_DOWNLOADS: pwOut,
				CEREA_SMOKE_NAME: basename(dlPath),
				CEREA_SMOKE_SHA256: createHash("sha256").update(expectBytes).digest("hex"),
			},
		}
	);
	assert.equal(
		goRun.status,
		0,
		`read_download against the real folder:\n${goRun.stdout}${goRun.stderr}`
	);
	step(
		"read_download returns the real download's size, sha256 and bytes and refuses stage, ../x, .x"
	);

	// 7. uploads: a staged copy (browser.stage's layout) reaches the page's file field; others are refused
	const stageId = "0123456789abcdef0123456789abcdef";
	const stageDir = join(pwOut, "stage", stageId);
	mkdirSync(stageDir, { recursive: true, mode: 0o700 });
	const upBytes = Buffer.from("staged invoice bytes\n");
	const upPath = join(stageDir, "invoice.txt");
	writeFileSync(upPath, upBytes, { mode: 0o600 });
	const up = await call("browser_navigate", { url: `${fx.base}/upload` });
	assert.ok(!up.isError, text(up));
	const upSnap = text(await call("browser_snapshot"));
	const field = /(?:button|textbox|generic)[^\n]*Invoice[^\n]*\[ref=(\w+)\]/i.exec(upSnap);
	assert.ok(field, `the file field in the snapshot:\n${upSnap}`);
	const chooser = text(await call("browser_click", { target: field[1] }));
	assert.match(chooser, /file chooser/i, `a file chooser opened:\n${chooser}`);
	// outside playwright-out: refused (before the bridge, by Playwright's roots)
	const outside = join(tmp, "outside.txt");
	writeFileSync(outside, "secret");
	const bad2 = await call("browser_file_upload", { paths: [outside] });
	assert.ok(
		bad2.isError || /not allowed|outside|denied|refus/i.test(text(bad2)),
		`a file outside playwright-out is refused: ${text(bad2)}`
	);
	step(
		`a path outside playwright-out is refused: ${text(bad2).replace(/\s+/g, " ").slice(0, 110)}`
	);
	const ok2 = await call("browser_file_upload", { paths: [upPath] });
	assert.ok(!ok2.isError, text(ok2));
	const upSnap2 = text(await call("browser_snapshot"));
	const send = /button "Send" \[ref=(\w+)\]/.exec(upSnap2);
	assert.ok(send, `a Send button:\n${upSnap2}`);
	await call("browser_click", { target: send[1] });
	await until(
		async () => fx.hits.uploads.length,
		(n) => n > 0,
		"the page to receive the upload"
	);
	const got = fx.hits.uploads.at(-1);
	assert.equal(got.field, "invoice");
	assert.equal(got.filename, "invoice.txt");
	assert.deepEqual(got.bytes, upBytes, "the page's file field received the staged bytes");
	step("the staged file reached the page's file input with its bytes");

	// 5. a wrong secret is refused
	const bad = readFileSync(endpointFile, "utf8").trim().replace(secret, "A".repeat(secret.length));
	await assert.rejects(chromium.connectOverCDP(bad, { timeout: 5000 }));
	step("a connection with the wrong secret is refused");

	// 8. the bridge itself refuses a non-staged path even if a client named it (the MCP client lets go first:
	// the bridge serves one task at a time)
	await client.close();
	client = undefined;
	await new Promise((r) => setTimeout(r, 1500));
	{
		// Playwright's own setInputFiles reads a local file and hands it over in the page (no CDP file
		// path), so the bridge's rule is checked with the raw command a runtime would send
		const ws = new WebSocket(readFileSync(endpointFile, "utf8").trim());
		await new Promise(
			(r, j) => (
				ws.once("open", r),
				ws.once("error", j),
				ws.once("close", (c, why) => j(new Error(`closed ${c} ${why}`)))
			)
		);
		let seq = 0;
		const pending = new Map();
		ws.on("message", (m) => {
			const d = JSON.parse(String(m));
			if (d.id && pending.has(d.id)) pending.get(d.id)(d);
		});
		const send = (method, params = {}, sessionId) =>
			new Promise((r) => {
				const id = ++seq;
				pending.set(id, r);
				ws.send(JSON.stringify({ id, method, params, sessionId }));
			});
		const sessionId = await new Promise(async (r) => {
			ws.on("message", (m) => {
				const d = JSON.parse(String(m));
				if (d.method === "Target.attachedToTarget" && d.params.targetInfo.url.startsWith(fx.base))
					r(d.params.sessionId);
			});
			await send("Target.setAutoAttach", {
				autoAttach: true,
				waitForDebuggerOnStart: false,
				flatten: true,
			});
		});
		await send("Page.navigate", { url: `${fx.base}/upload` }, sessionId); // the form post left the page
		await new Promise((r) => setTimeout(r, 1000));
		const doc = (await send("DOM.getDocument", {}, sessionId)).result.root;
		const nodeId = (
			await send(
				"DOM.querySelector",
				{ nodeId: doc.nodeId, selector: "input[type=file]" },
				sessionId
			)
		).result.nodeId;
		for (const files of [[outside], [join(stageDir, "..", "..", "x")]]) {
			const r = await send("DOM.setFileInputFiles", { nodeId, files }, sessionId);
			assert.match(r.error?.message ?? "", /not available here/, `refused: ${files}`);
		}
		const okr = await send("DOM.setFileInputFiles", { nodeId, files: [upPath] }, sessionId);
		assert.ok(!okr.error, `the staged copy is accepted: ${JSON.stringify(okr)}`);
		ws.close();
	}
	step("the bridge refuses DOM.setFileInputFiles for a non-staged path");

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
