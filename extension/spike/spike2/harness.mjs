// Spike 2: unmodified Playwright MCP (--extension) -> fake launcher -> tunnel -> Cerea extension.
// Times the same actions as spike 1 at several one-way delays, then checks the ceiling.
import fs from "node:fs";
import { startTunnel } from "./tunnel.mjs";
import { startSite } from "../site/server.mjs";
import { launchBrowser, startMcp, text } from "./lib2.mjs";

const DELAYS = (process.env.DELAYS || "0,25,50").split(",").map(Number);
const REPS = Number(process.env.REPS || 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const site = await startSite();
const base = `http://127.0.0.1:${site.port}`;
const tun = await startTunnel({ delayMs: DELAYS[0] });
const { ctx } = await launchBrowser(tun.linkUrl);
await Promise.race([tun.waitForExtension(), sleep(20000).then(() => Promise.reject(new Error("extension did not connect")))]);
const sw = ctx.serviceWorkers()[0];
const outsideTab = ctx.pages().find((p) => p.url() === "about:blank");
const groups = async () =>
	sw.evaluate(async () => {
		const gs = await chrome.tabGroups.query({});
		const tabs = await chrome.tabs.query({});
		return gs.map((g) => ({ id: g.id, title: g.title, color: g.color, tabs: tabs.filter((t) => t.groupId === g.id).map((t) => t.url) }));
	});
const notes = [];
notes.push("groups before MCP connects: " + JSON.stringify(await groups()));
const mcp = await startMcp(tun.ctl, ["--session-name", "Cerea", "--session-color", "red"]);

const results = [];
let delay = 0;
async function timed(label, name, args, { record = true } = {}) {
	tun.reset();
	const t0 = performance.now();
	const r = await mcp.client.callTool({ name, arguments: args });
	const ms = performance.now() - t0;
	const out = text(r);
	const ok = !r.isError;
	if (record) results.push({ delay, tool: label, ms, rt: tun.stats().toExtension, ok });
	if (!ok) console.log(`  ! ${label} failed: ${out.slice(0, 300)}`);
	return out;
}
const refOf = (snap, re) => {
	const line = snap.split("\n").find((l) => re.test(l));
	const m = line && line.match(/\[ref=([a-z0-9]+)\]/);
	if (!m) throw new Error(`no ref for ${re}\n${snap.slice(0, 800)}`);
	return m[1];
};

// first call: connection cost, untimed in the tables
{
	tun.setDelay(DELAYS[0]);
	const t0 = performance.now();
	await timed("first navigate (connect)", "browser_navigate", { url: `${base}/` }, { record: false });
	notes.push(`first browser_navigate incl. spawn of the launcher, connect and attach: ${Math.round(performance.now() - t0)} ms at ${DELAYS[0]} ms one-way`);
	notes.push("groups after MCP connected: " + JSON.stringify(await groups()));
	notes.push("launcher announced: " + JSON.stringify(tun.announced.map((a) => a.options)));
}

for (const d of DELAYS) {
	delay = d;
	tun.setDelay(d);
	console.log(`--- one-way delay ${d} ms (RTT ${2 * d} ms)`);
	for (let i = 0; i < REPS; i++) await timed("browser_navigate (form)", "browser_navigate", { url: `${base}/` });
	let snap;
	for (let i = 0; i < REPS; i++) snap = await timed("browser_snapshot (form)", "browser_snapshot", {});
	const nameRef = refOf(snap, /textbox "Name"/);
	const cntRef = refOf(snap, /button "Count up"/);
	for (let i = 0; i < REPS; i++)
		await timed("browser_click (button)", "browser_click", { element: "counter button", target: cntRef });
	for (let i = 0; i < REPS; i++)
		await timed("browser_type (text input)", "browser_type", { element: "Name input", target: nameRef, text: `spike ${i}` });
	for (let i = 0; i < REPS; i++) {
		await timed("nav form (untimed)", "browser_navigate", { url: `${base}/` }, { record: false });
		const s = await timed("snap (untimed)", "browser_snapshot", {}, { record: false });
		await timed("browser_click (link target=_blank)", "browser_click", { element: "second page link", target: refOf(s, /link "Open second page/) });
		await sleep(300);
		const list = await timed("browser_tabs list", "browser_tabs", { action: "list" });
		if (i === 0 && d === DELAYS[0]) notes.push("tabs after target=_blank click:\n" + list);
		const m = [...list.matchAll(/- (\d+):.*Second page|- (\d+):.*\/second/g)][0];
		const idx = m ? Number(m[1] ?? m[2]) : 1;
		await timed("browser_tabs select (new tab)", "browser_tabs", { action: "select", index: idx });
		const s2 = await timed("browser_snapshot (new tab)", "browser_snapshot", {});
		if (!/Second page/.test(s2)) notes.push(`rep ${i} @${d}: new tab snapshot did not show the second page`);
		await timed("close (untimed)", "browser_tabs", { action: "close", index: idx }, { record: false });
		await timed("select 0 (untimed)", "browser_tabs", { action: "select", index: 0 }, { record: false });
	}
	// a tab opened by Playwright itself (Target.createTarget)
	for (let i = 0; i < Math.min(REPS, 3); i++) {
		await timed("browser_tabs new", "browser_tabs", { action: "new", url: `${base}/second` });
		const list = await timed("list (untimed)", "browser_tabs", { action: "list" }, { record: false });
		if (i === 0 && d === DELAYS[0]) {
			notes.push("tabs after browser_tabs new:\n" + list);
			notes.push("groups after browser_tabs new: " + JSON.stringify(await groups()));
		}
		const n = [...list.matchAll(/- (\d+):/g)].length - 1;
		await timed("close new (untimed)", "browser_tabs", { action: "close", index: n }, { record: false });
		await timed("select 0 (untimed)", "browser_tabs", { action: "select", index: 0 }, { record: false });
	}
}
notes.push("commands the extension refused during all normal flows: " + JSON.stringify(tun.denied));
const deniedNormal = tun.denied.length;

// ---- ceiling: raw commands sent to the extension as a compromised server would ----
const ceiling = [];
tun.setDelay(0);
const sid = tun.firstSid();
const raw = async (label, method, params, sessionId) => {
	const r = await tun.rawCall(sid, method, params, sessionId);
	ceiling.push({ label, outcome: r.error ? "refused" : r.timeout ? "timeout" : "ALLOWED", detail: (r.error?.message || JSON.stringify(r.result) || "").slice(0, 120) });
};
await timed("nav (untimed)", "browser_navigate", { url: `${base}/` }, { record: false });
const outside = outsideTab; // the browser's own first tab: the user's tab, outside the group
await outside.goto(`${base}/second`);
await sleep(300);
const info = await sw.evaluate(async () => {
	const tabs = await chrome.tabs.query({});
	const ts = await chrome.debugger.getTargets();
	return { tabs: tabs.map((t) => ({ id: t.id, url: t.url, groupId: t.groupId })), ts: ts.map((t) => ({ tabId: t.tabId, id: t.id, attached: t.attached })) };
});
const out = info.tabs.find((t) => t.groupId === -1 && /second/.test(t.url || "")) ?? (console.log(JSON.stringify(info.tabs)), null);
const grp = info.tabs.find((t) => t.groupId !== -1);
ceiling.push({ label: "tabs in the browser", outcome: "info", detail: `${info.tabs.length} tabs, ${info.tabs.filter((t) => t.groupId !== -1).length} in a group; owned by the extension: ${await sw.evaluate((id) => owned.has(id), out.id)}` });
const outTarget = info.ts.find((t) => t.tabId === out.id).id;
await raw("Target.closeTarget on the outside tab (its real targetId)", "Target.closeTarget", { targetId: outTarget });
await raw("Target.attachToTarget on the outside tab", "Target.attachToTarget", { targetId: outTarget, flatten: true });
await raw("Target.setAutoAttach, then is the outside tab announced?", "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
await sleep(200);
ceiling.push({ label: "outside tab attached after setAutoAttach", outcome: (await sw.evaluate((id) => owned.has(id) || [...sessions.values()].some((s) => s.targets.has(id)), out.id)) ? "ALLOWED" : "refused", detail: "" });
await raw("Runtime.evaluate with a guessed sessionId", "Runtime.evaluate", { expression: "1" }, "pw-tab-99");
for (const m of ["Storage.getCookies", "Storage.getUsageAndQuota", "Browser.close", "Browser.getHistograms", "Network.getAllCookies", "Target.getTargets", "Target.createBrowserContext", "Browser.setPermission"])
	await raw(`${m} without a session (browser level)`, m, {});
const sess = "pw-tab-1";
for (const m of ["Network.getAllCookies", "Network.getCookies", "Network.setCookie", "Storage.getCookies", "Browser.close", "DOMStorage.enable", "Target.createTarget", "Target.attachToBrowserTarget", "Fetch.enable", "Page.printToPDF"])
	await raw(`${m} on the first attached group tab`, m, {}, sess);
await raw("Runtime.evaluate on the group tab (control: must work)", "Runtime.evaluate", { expression: "1+1", returnByValue: true }, sess);
await raw("Target.createTarget (control: allowed, opens a group tab)", "Target.createTarget", { url: "about:blank" });
// a tab dragged out of the group is refused and released at once
const dragged = await sw.evaluate(async () => {
	const g = (await chrome.tabGroups.query({}))[0];
	const t = (await chrome.tabs.query({ groupId: g.id }))[0];
	await chrome.tabs.ungroup(t.id);
	return t.id;
});
await sleep(300);
await raw("Runtime.evaluate on a group tab after it was dragged out", "Runtime.evaluate", { expression: "1" }, sess);
ceiling.push({ label: "dragged-out tab still owned/attached by the extension", outcome: (await sw.evaluate((id) => owned.has(id) || [...sessions.values()].some((s) => s.targets.has(id)), dragged)) ? "ALLOWED" : "released", detail: "" });
await outside.close();

await mcp.close();
await ctx.close();
await tun.close();
site.close();

const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const tools = [...new Set(results.map((r) => r.tool))];
let md = `| Tool | ${DELAYS.map((d) => `${d} ms one-way (median / max ms)`).join(" | ")} | extension round trips (median / max) | failed / n |\n| --- | ${DELAYS.map(() => "---").join(" | ")} | --- | --- |\n`;
for (const t of tools) {
	const cells = DELAYS.map((d) => {
		const rs = results.filter((r) => r.tool === t && r.delay === d);
		return rs.length ? `${Math.round(med(rs.map((r) => r.ms)))} / ${Math.round(Math.max(...rs.map((r) => r.ms)))}` : "-";
	});
	const rts = results.filter((r) => r.tool === t);
	md += `| ${t} | ${cells.join(" | ")} | ${med(rts.map((r) => r.rt))} / ${Math.max(...rts.map((r) => r.rt))} | ${rts.filter((r) => !r.ok).length} / ${rts.length} |\n`;
}
fs.mkdirSync("results", { recursive: true });
fs.writeFileSync("results/run.json", JSON.stringify({ deniedNormal, deniedAll: tun.denied, delays: DELAYS, reps: REPS, table: md, ceiling, notes, results }, null, 1));
console.log(md);
console.log("notes:\n" + notes.join("\n"));
console.log("ceiling:", JSON.stringify(ceiling, null, 1));
process.exit(0);
