// Cerea browser extension spike (ADR 0149). A pipe with limits, not an engine.
// Apache-2.0. The RPC shape (chrome.debugger.* / chrome.tabs.* calls out of the relay,
// chrome.debugger.onEvent etc. back) follows Playwright's extension protocol v2.

const GROUP_TITLE = "Cerea";

// Methods the extension refuses whatever the server asks (ADR 0149 item 7).
const DENY = [
	/^Storage\./,
	/^Browser\.(?!getVersion$)/,
	/^Network\.(getAllCookies|getCookies|setCookie|setCookies|deleteCookies|clearBrowserCookies)$/,
	/^(DOMStorage|IndexedDB|CacheStorage)\./,
	/^Target\.(createTarget|closeTarget|attachToBrowserTarget|exposeDevToolsProtocol|createBrowserContext|disposeBrowserContext|getBrowserContexts|getTargets)$/,
	/^(SystemInfo|Security|Extensions)\./,
];
const RPC_ALLOWED = new Set([
	"chrome.debugger.attach",
	"chrome.debugger.detach",
	"chrome.debugger.sendCommand",
	"chrome.tabs.create",
	"chrome.tabs.remove",
]);

let ws = null;
let groupId = -1;
const attached = new Set();

async function config() {
	return (await fetch(chrome.runtime.getURL("config.json"))).json();
}
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const event = (method, ...params) => send({ method, params });

async function inGroup(tabId) {
	if (groupId < 0 || tabId === undefined) return false;
	try {
		return (await chrome.tabs.get(tabId)).groupId === groupId;
	} catch {
		return false;
	}
}
async function ensureGroup() {
	if (groupId >= 0) {
		try {
			await chrome.tabGroups.get(groupId);
			return groupId;
		} catch {
			groupId = -1;
		}
	}
	const tab = await chrome.tabs.create({ url: "about:blank" });
	groupId = await chrome.tabs.group({ tabIds: [tab.id] });
	await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "blue" });
	return groupId;
}
async function groupTabs() {
	return groupId < 0 ? [] : chrome.tabs.query({ groupId });
}
const slim = (t) => ({
	id: t.id,
	url: t.url || t.pendingUrl,
	title: t.title,
	windowId: t.windowId,
	openerTabId: t.openerTabId,
	groupId: t.groupId,
});

async function handle(method, params) {
	if (!RPC_ALLOWED.has(method)) throw new Error(`denied: rpc ${method}`);
	switch (method) {
		case "chrome.tabs.create": {
			await ensureGroup();
			const windowId = (await groupTabs())[0]?.windowId;
			const tab = await chrome.tabs.create({ ...params[0], windowId });
			await chrome.tabs.group({ tabIds: [tab.id], groupId });
			return slim(await chrome.tabs.get(tab.id));
		}
		case "chrome.tabs.remove": {
			if (!(await inGroup(params[0]))) throw new Error("denied: tab not in the Cerea group");
			await chrome.tabs.remove(params[0]);
			return {};
		}
		case "chrome.debugger.attach": {
			const [target, version] = params;
			if (!(await inGroup(target.tabId))) throw new Error("denied: tab not in the Cerea group");
			await chrome.debugger.attach({ tabId: target.tabId }, version);
			attached.add(target.tabId);
			return {};
		}
		case "chrome.debugger.detach": {
			attached.delete(params[0].tabId);
			await chrome.debugger.detach({ tabId: params[0].tabId }).catch(() => {});
			return {};
		}
		case "chrome.debugger.sendCommand": {
			const [target, cdpMethod, cdpParams] = params;
			if (!attached.has(target.tabId) || !(await inGroup(target.tabId))) {
				throw new Error("denied: tab not in the Cerea group");
			}
			if (DENY.some((re) => re.test(cdpMethod))) {
				throw new Error(`denied: ${cdpMethod}`);
			}
			return (await chrome.debugger.sendCommand(target, cdpMethod, cdpParams)) ?? {};
		}
	}
}

chrome.debugger.onEvent.addListener((source, method, params) => {
	if (attached.has(source.tabId)) event("chrome.debugger.onEvent", source, method, params);
});
chrome.debugger.onDetach.addListener((source, reason) => {
	if (attached.delete(source.tabId)) event("chrome.debugger.onDetach", source, reason);
});
// Tell the relay about a group tab once. Chrome puts a tab opened by a group tab (link with
// target=_blank, window.open) into the opener's group by itself; we also group it if it did not.
const announced = new Set();
async function announce(tabId) {
	if (announced.has(tabId) || !(await inGroup(tabId))) return;
	announced.add(tabId);
	event("chrome.tabs.onCreated", slim(await chrome.tabs.get(tabId)));
}
chrome.tabs.onCreated.addListener(async (tab) => {
	if (groupId < 0) return;
	if (tab.groupId === groupId) return announce(tab.id);
	if (tab.openerTabId === undefined || !(await inGroup(tab.openerTabId))) return;
	try {
		await chrome.tabs.group({ tabIds: [tab.id], groupId });
		await announce(tab.id);
	} catch (e) {
		console.warn("could not group opener-created tab", e.message);
	}
});
chrome.tabs.onRemoved.addListener((tabId) => {
	announced.delete(tabId);
	if (attached.delete(tabId)) event("chrome.tabs.onRemoved", tabId);
});
// The user drags a tab into the group (share it) or out of it (take it back).
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
	if (info.groupId === undefined) return;
	if (info.groupId === groupId) return announce(tabId);
	announced.delete(tabId);
	if (attached.delete(tabId)) {
		await chrome.debugger.detach({ tabId }).catch(() => {});
		event("chrome.tabs.onRemoved", tabId);
	}
});

async function connect() {
	const cfg = await config();
	ws = new WebSocket(cfg.relayUrl);
	ws.onopen = async () => {
		await ensureGroup();
		for (const t of await groupTabs()) await announce(t.id);
		event("extension.initialized");
		setInterval(() => send({ method: "extension.ping" }), 20000); // keeps the worker alive
	};
	ws.onmessage = async (m) => {
		const { id, method, params } = JSON.parse(m.data);
		try {
			send({ id, result: await handle(method, params) });
		} catch (e) {
			send({ id, error: String(e.message || e) });
		}
	};
	ws.onclose = () => setTimeout(connect, 1000);
}
connect();
