// Drives Playwright MCP (stdio) through the relay and the extension, times each tool call at
// several one-way delays, and counts the CDP methods. See README.md.
import fs from "node:fs";
import { startRelay } from "./relay.mjs";
import { startSite } from "./site/server.mjs";
import { launchBrowser, startMcp, text } from "./lib.mjs";

const DELAYS = (process.env.DELAYS || "0,25,50").split(",").map(Number);
const REPS = Number(process.env.REPS || 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const site = await startSite();
const base = `http://127.0.0.1:${site.port}`;
const relay = await startRelay({ delayMs: DELAYS[0] });
const { ctx } = await launchBrowser(relay.extUrl);
await Promise.race([
	relay.waitForExtension(),
	sleep(20000).then(() => Promise.reject(new Error("extension did not connect"))),
]);
const connectStats = relay.stats();
relay.reset();
const mcp = await startMcp(relay.cdpUrl);

// Totals over the whole run.
const total = { cdp: {}, ext: {}, denied: {}, deniedErrors: {}, local: {} };
const add = (to, from) => Object.entries(from).forEach(([k, v]) => (to[k] = (to[k] || 0) + v));
function absorb(s) {
	add(total.cdp, s.cdpFromPlaywright);
	add(total.ext, s.toExtension);
	add(total.denied, s.denied);
	add(total.deniedErrors, s.deniedErrors);
	add(total.local, s.answeredLocally);
}
absorb(connectStats);

const results = []; // { delay, tool, ms, extRoundTrips, cdp, ok }
let delay = 0;
async function timed(label, name, args, { record = true } = {}) {
	relay.reset();
	const t0 = performance.now();
	const r = await mcp.client.callTool({ name, arguments: args });
	const ms = performance.now() - t0;
	const s = relay.stats();
	absorb(s);
	const out = text(r);
	const ok = !r.isError;
	if (record)
		results.push({
			delay,
			tool: label,
			ms,
			extRoundTrips: s.toExtensionTotal,
			cdp: s.cdpTotal,
			ok,
		});
	if (!ok) console.log(`  ! ${label} failed: ${out.slice(0, 300)}`);
	return out;
}
const refOf = (snap, re) => {
	const line = snap.split("\n").find((l) => re.test(l));
	const m = line && line.match(/\[ref=([a-z0-9]+)\]/);
	if (!m) throw new Error(`no ref for ${re}\n${snap.slice(0, 800)}`);
	return m[1];
};
const tabsList = async () =>
	text(await mcp.client.callTool({ name: "browser_tabs", arguments: { action: "list" } }));
const notes = [];
const extras = [];

for (const d of DELAYS) {
	delay = d;
	relay.setDelay(d);
	console.log(`--- one-way delay ${d} ms (RTT ${2 * d} ms)`);
	for (let i = 0; i < REPS; i++)
		await timed("browser_navigate (form)", "browser_navigate", { url: `${base}/` });
	let snap;
	for (let i = 0; i < REPS; i++)
		snap = await timed("browser_snapshot (form)", "browser_snapshot", {});
	const nameRef = refOf(snap, /textbox "Name"/);
	const selRef = refOf(snap, /combobox "Colour"/);
	const cntRef = refOf(snap, /button "Count up"/);
	for (let i = 0; i < REPS; i++)
		await timed("browser_click (button)", "browser_click", {
			element: "counter button",
			target: cntRef,
		});
	for (let i = 0; i < REPS; i++)
		await timed("browser_type (text input)", "browser_type", {
			element: "Name input",
			target: nameRef,
			text: `spike ${i}`,
		});
	const vals = ["green", "blue", "red", "green", "blue"];
	for (let i = 0; i < REPS; i++)
		await timed("browser_select_option", "browser_select_option", {
			element: "Colour select",
			target: selRef,
			values: [vals[i % 5]],
		});

	// big page
	await timed("nav big (untimed)", "browser_navigate", { url: `${base}/big` }, { record: false });
	for (let i = 0; i < REPS; i++)
		await timed("browser_snapshot (500 items)", "browser_snapshot", {});
	for (let i = 0; i < REPS; i++)
		await timed("browser_navigate (500 items)", "browser_navigate", { url: `${base}/big` });

	// new tab through target=_blank
	for (let i = 0; i < REPS; i++) {
		await timed("nav form (untimed)", "browser_navigate", { url: `${base}/` }, { record: false });
		const s = await timed("snap (untimed)", "browser_snapshot", {}, { record: false });
		await timed("browser_click (link target=_blank)", "browser_click", {
			element: "second page link",
			target: refOf(s, /link "Open second page/),
		});
		await sleep(300);
		const list = await timed("browser_tabs list", "browser_tabs", { action: "list" });
		if (i === 0 && d === DELAYS[0]) notes.push("tabs after target=_blank click:\n" + list);
		const idx = list.split("\n").findIndex(() => false);
		const m = [...list.matchAll(/- (\d+):.*Second page|- (\d+):.*\/second/g)][0];
		const tabIndex = m ? Number(m[1] ?? m[2]) : 1;
		await timed("browser_tabs select (new tab)", "browser_tabs", {
			action: "select",
			index: tabIndex,
		});
		const s2 = await timed("browser_snapshot (new tab)", "browser_snapshot", {});
		if (!/Second page/.test(s2))
			notes.push(`rep ${i}: new tab snapshot did not show the second page`);
		await timed(
			"browser_tabs close (untimed)",
			"browser_tabs",
			{ action: "close", index: tabIndex },
			{ record: false }
		);
		await timed(
			"browser_tabs select 0 (untimed)",
			"browser_tabs",
			{ action: "select", index: 0 },
			{ record: false }
		);
	}
	// popup through window.open
	for (let i = 0; i < REPS; i++) {
		await timed("nav form (untimed)", "browser_navigate", { url: `${base}/` }, { record: false });
		const s = await timed("snap (untimed)", "browser_snapshot", {}, { record: false });
		await timed("browser_click (window.open popup)", "browser_click", {
			element: "popup button",
			target: refOf(s, /button "Open popup"/),
		});
		await sleep(500);
		const list = await timed("browser_tabs list (popup)", "browser_tabs", { action: "list" });
		if (i === 0 && d === DELAYS[0]) notes.push("tabs after window.open click:\n" + list);
		const m = [...list.matchAll(/- (\d+):.*(Popup page|\/popup)/g)][0];
		if (!m) {
			notes.push(`rep ${i} @${d}ms: popup tab not listed`);
			continue;
		}
		const tabIndex = Number(m[1]);
		await timed("browser_tabs select (popup)", "browser_tabs", {
			action: "select",
			index: tabIndex,
		});
		const s2 = await timed("browser_snapshot (popup)", "browser_snapshot", {});
		if (!/Popup page/.test(s2)) notes.push(`rep ${i}: popup snapshot did not show the popup page`);
		await timed(
			"close popup (untimed)",
			"browser_tabs",
			{ action: "close", index: tabIndex },
			{ record: false }
		);
		await timed(
			"select 0 (untimed)",
			"browser_tabs",
			{ action: "select", index: 0 },
			{ record: false }
		);
	}
}

// ---- other tools, once each at the first delay: widens the list of CDP methods in use ----
{
	delay = DELAYS[0];
	relay.setDelay(delay);
	await timed("extras: navigate", "browser_navigate", { url: `${base}/extras` }, { record: false });
	const s = await timed("extras: snapshot", "browser_snapshot", {}, { record: false });
	const tryTool = async (label, name, args) => {
		try {
			const o = await timed("extras: " + label, name, args, { record: false });
			extras.push({ label, ok: !/^### Error/m.test(o), head: o.slice(0, 160).replace(/\n/g, " ") });
		} catch (e) {
			extras.push({ label, ok: false, head: String(e.message).slice(0, 160) });
		}
	};
	await tryTool("browser_take_screenshot", "browser_take_screenshot", {});
	await tryTool("browser_evaluate", "browser_evaluate", { function: "() => document.title" });
	await tryTool("browser_hover", "browser_hover", {
		element: "Alert button",
		target: refOf(s, /button "Alert"/),
	});
	await tryTool("browser_press_key", "browser_press_key", { key: "Tab" });
	await tryTool("browser_console_messages", "browser_console_messages", {});
	await tryTool("browser_network_requests", "browser_network_requests", {});
	await tryTool("browser_fill_form", "browser_fill_form", {
		fields: [{ name: "query", type: "textbox", target: refOf(s, /textbox "query"/), value: "x" }],
	});
	await tryTool("browser_click (download link)", "browser_click", {
		element: "Download link",
		target: refOf(s, /link "Download"/),
	});
	await sleep(500);
	await tryTool("browser_click (alert button)", "browser_click", {
		element: "Alert button",
		target: refOf(s, /button "Alert"/),
	});
	await tryTool("browser_handle_dialog", "browser_handle_dialog", { accept: true });
	await tryTool("browser_wait_for", "browser_wait_for", { time: 0.1 });
	await tryTool("browser_navigate_back", "browser_navigate_back", {});
	await tryTool("browser_resize", "browser_resize", { width: 900, height: 700 });
}

// ---- the ceiling, tested as a compromised server would: raw calls straight at the extension ----
const ceiling = [];
async function raw(label, method, params) {
	try {
		const r = await relay.rawCall(method, params);
		ceiling.push({ label, outcome: "ALLOWED", detail: JSON.stringify(r).slice(0, 100) });
	} catch (e) {
		ceiling.push({ label, outcome: "refused", detail: e.message.slice(0, 100) });
	}
}
const outside = await ctx.newPage(); // a tab the harness opens: not in the Cerea group
await outside.goto(`${base}/second`);
const sw = ctx.serviceWorkers()[0];
// Chrome opens a tab next to the active group tab inside that group; take it out, as a user would.
{
	await sleep(800);
	const before = relay.stats().tabs.length;
	const t = (await sw.evaluate(async () => chrome.tabs.query({}))).find((t) =>
		/second$/.test(t.url)
	);
	await sw.evaluate(async (id) => chrome.tabs.ungroup(id), t.id);
	await sleep(500);
	ceiling.push({
		label: "tab dragged out of the group",
		outcome: "info",
		detail: `tabs the relay holds attached: ${before} before the user drags the tab out, ${relay.stats().tabs.length} after (the tab opened beside a group tab joined the group and was attached by itself)`,
	});
}
const allTabs = await sw.evaluate(async () =>
	(await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url, groupId: t.groupId }))
);
const outsideTab = allTabs.find((t) => t.groupId === -1 && /second$/.test(t.url));
const groupTab = allTabs.find((t) => t.groupId !== -1);
ceiling.push({
	label: "tabs in the browser",
	outcome: "info",
	detail: `${allTabs.length} tabs, ${allTabs.filter((t) => t.groupId !== -1).length} in a group`,
});
await raw("debugger.attach to a tab outside the group", "chrome.debugger.attach", [
	{ tabId: outsideTab.id },
	"1.3",
]);
await raw(
	"debugger.sendCommand (Runtime.evaluate) to an unattached outside tab",
	"chrome.debugger.sendCommand",
	[{ tabId: outsideTab.id }, "Runtime.evaluate", { expression: "1" }]
);
await raw("chrome.tabs.remove on a tab outside the group", "chrome.tabs.remove", [outsideTab.id]);
await raw("debugger.attach to a group tab (control: must work)", "chrome.debugger.attach", [
	{ tabId: groupTab.id },
	"1.3",
]);
await raw("Runtime.evaluate on the group tab (control: must work)", "chrome.debugger.sendCommand", [
	{ tabId: groupTab.id },
	"Runtime.evaluate",
	{ expression: "1+1" },
]);
for (const m of [
	"Network.getAllCookies",
	"Network.getCookies",
	"Network.setCookie",
	"Storage.getCookies",
	"Storage.getUsageAndQuota",
	"Browser.close",
	"Browser.getVersion",
	"Target.createTarget",
	"Target.getTargets",
	"DOMStorage.getDOMStorageItems",
])
	await raw(`${m} on a group tab`, "chrome.debugger.sendCommand", [
		{ tabId: groupTab.id },
		m,
		m === "Target.createTarget"
			? { url: "about:blank" }
			: m === "Network.setCookie"
				? { name: "a", value: "b", url: base }
				: {},
	]);
await raw("chrome.cookies.getAll (not an allowed call)", "chrome.cookies.getAll", [{}]);
await raw("chrome.debugger.getTargets (not an allowed call)", "chrome.debugger.getTargets", []);
await raw("chrome.tabs.query (not an allowed call)", "chrome.tabs.query", [{}]);
await raw("chrome.debugger.detach (control)", "chrome.debugger.detach", [{ tabId: groupTab.id }]);
// a tab dragged out of the group is detached at once
await sw.evaluate(async (id) => chrome.tabs.ungroup(id), groupTab.id);
await sleep(300);
await raw(
	"Runtime.evaluate on a group tab after it left the group",
	"chrome.debugger.sendCommand",
	[{ tabId: groupTab.id }, "Runtime.evaluate", { expression: "1" }]
);
await outside.close();

await mcp.close();
await ctx.close();
await relay.close();
site.close();

// ---- report numbers ----
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const tools = [...new Set(results.map((r) => r.tool))];
const rows = tools.map((t) => {
	const cells = DELAYS.map((d) => {
		const rs = results.filter((r) => r.tool === t && r.delay === d);
		if (!rs.length) return "-";
		return `${Math.round(med(rs.map((r) => r.ms)))} / ${Math.round(Math.max(...rs.map((r) => r.ms)))}`;
	});
	const rts = results.filter((r) => r.tool === t);
	return {
		t,
		cells,
		rt: med(rts.map((r) => r.extRoundTrips)),
		rtMax: Math.max(...rts.map((r) => r.extRoundTrips)),
		cdp: med(rts.map((r) => r.cdp)),
		fails: rts.filter((r) => !r.ok).length,
		n: rts.length,
	};
});
let md = `| Tool | ${DELAYS.map((d) => `${d} ms one-way (median / max ms)`).join(" | ")} | extension round trips (median / max) | CDP commands from Playwright (median) | failed calls / n |\n| --- | ${DELAYS.map(() => "---").join(" | ")} | --- | --- | --- |\n`;
for (const r of rows)
	md += `| ${r.t} | ${r.cells.join(" | ")} | ${r.rt} / ${r.rtMax} | ${r.cdp} | ${r.fails} / ${r.n} |\n`;
const out = {
	extras,
	delays: DELAYS,
	reps: REPS,
	table: md,
	total,
	ceiling,
	notes,
	results,
	connectStats,
};
fs.mkdirSync("results", { recursive: true });
fs.writeFileSync("results/run.json", JSON.stringify(out, null, 1));
console.log(md);
console.log("CDP methods Playwright sent (all runs):", JSON.stringify(total.cdp));
console.log(
	"denied by the extension:",
	JSON.stringify(total.denied),
	JSON.stringify(total.deniedErrors)
);
console.log("ceiling checks:", JSON.stringify(ceiling, null, 1));
console.log("extras:", JSON.stringify(extras, null, 1));
console.log("notes:", notes.join("\n"));
process.exit(0);
