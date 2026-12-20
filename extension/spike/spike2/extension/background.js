// Cerea browser extension, spike 2 (ADR 0149 decision 3): the extension side of Playwright's
// "extension protocol v3", reached through a Cerea tunnel instead of a loopback relay URL.
//
// The session logic (ClientSession: browser-level CDP commands answered here, one flat session per
// tab, Target.attachedToTarget carrying the tabId, createTarget/closeTarget through chrome.tabs)
// follows Microsoft's Playwright extension (packages/extension, src/clientSession.ts and
// src/tabRegistry.ts, Apache-2.0, Copyright (c) Microsoft Corporation, read from the published
// build 0.7.0). Changes: transport is the Cerea link (frames {sid, t, d}), tab selection is the
// "Cerea" tab group only (no connect page, no picker, no token), and an allowlist of CDP methods.

const GROUP_TITLE = "Cerea";

// CDP commands accepted on a tab session: what Playwright MCP 0.0.87 sent in spike 1, plus what
// spike 2 added. Everything else is refused (an allowlist, stricter than Microsoft's denylist).
const TAB_ALLOW = new Set(
	`Runtime.callFunctionOn Runtime.releaseObject Runtime.evaluate Runtime.enable Runtime.runIfWaitingForDebugger
DOM.describeNode DOM.resolveNode DOM.scrollIntoViewIfNeeded DOM.getContentQuads
Input.dispatchMouseEvent Input.dispatchKeyEvent Input.insertText
Page.enable Page.navigate Page.bringToFront Page.getFrameTree Page.setLifecycleEventsEnabled
Page.addScriptToEvaluateOnNewDocument Page.createIsolatedWorld Page.setInterceptFileChooserDialog
Page.getLayoutMetrics Page.captureScreenshot Page.handleJavaScriptDialog Page.getNavigationHistory
Page.navigateToHistoryEntry Log.enable Network.enable Inspector.enable
Emulation.setFocusEmulationEnabled Emulation.setDeviceMetricsOverride Target.setAutoAttach`.split(
		/\s+/
	)
);
// Commands without a sessionId (browser level) that this extension answers itself.
const BROWSER_LEVEL = new Set([
	"Browser.getVersion",
	"Browser.setDownloadBehavior",
	"Target.setAutoAttach",
	"Target.getTargetInfo",
	"Target.createTarget",
	"Target.closeTarget",
]);

let link = null;
let groupId = -1;
let groupWindowId;
const sessions = new Map(); // sid -> Session
const owned = new Map(); // tabId -> { session, attached, announced }
const denied = [];

const log = (...a) => console.log("[cerea]", ...a);
const sendFrame = (f) => link && link.readyState === 1 && link.send(JSON.stringify(f));
const NON_DEBUGGABLE = ["chrome:", "edge:", "devtools:"];
const debuggable = (url) => !NON_DEBUGGABLE.some((s) => url?.startsWith(s));

// ---- the Cerea tab group, created when the extension opens (owner's requirement) ----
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
	groupWindowId = tab.windowId;
	await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "blue" });
	return groupId;
}
async function inGroup(tabId) {
	if (groupId < 0 || tabId === undefined) return false;
	try {
		return (await chrome.tabs.get(tabId)).groupId === groupId;
	} catch {
		return false;
	}
}

class Session {
	constructor(sid, options) {
		this.sid = sid;
		this.options = options;
		this.autoAttach = false;
		this.targets = new Map(); // tabId -> { sessionId, targetInfo, childSessionIds }
		this.attachable = new Set();
		this.last = 0;
		this.pending = new Map();
	}
	send(message) {
		sendFrame({ sid: this.sid, t: "msg", d: JSON.stringify(message) });
	}
	claim(tab) {
		if (owned.has(tab.id)) return;
		owned.set(tab.id, { session: this });
		if (!debuggable(tab.url || tab.pendingUrl)) return;
		this.attachable.add(tab.id);
		if (this.autoAttach) this.attach(tab.id).catch(() => {});
	}
	async release(tabId) {
		this.attachable.delete(tabId);
		owned.delete(tabId);
		const t = this.targets.get(tabId);
		if (t) {
			this.targets.delete(tabId);
			this.send({
				method: "Target.detachedFromTarget",
				params: { sessionId: t.sessionId, targetId: t.targetInfo.targetId },
			});
		}
		await chrome.debugger.detach({ tabId }).catch(() => {});
	}
	// One attach per tab at a time: a new group tab is attached both by auto-attach and, for
	// Target.createTarget, by the command that made it.
	attach(tabId) {
		const existing = this.targets.get(tabId);
		if (existing) return Promise.resolve(existing);
		if (!this.pending.has(tabId)) {
			const p = this.doAttach(tabId).finally(() => this.pending.delete(tabId));
			this.pending.set(tabId, p);
		}
		return this.pending.get(tabId);
	}
	async doAttach(tabId) {
		if (!(await inGroup(tabId))) throw new Error("denied: tab not in the Cerea group");
		await chrome.debugger.attach({ tabId }, "1.3");
		const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo");
		const target = { sessionId: `pw-tab-${++this.last}`, targetInfo, childSessionIds: new Set() };
		this.targets.set(tabId, target);
		this.send({
			method: "Target.attachedToTarget",
			params: {
				sessionId: target.sessionId,
				targetInfo: { ...targetInfo, attached: true, tabId },
				waitingForDebugger: false,
			},
		});
		return target;
	}
	cdpEvent(source, method, params) {
		const t = this.targets.get(source.tabId);
		if (!t) return;
		if (method === "Target.attachedToTarget") t.childSessionIds.add(params.sessionId);
		else if (method === "Target.detachedFromTarget") t.childSessionIds.delete(params.sessionId);
		this.send({ sessionId: source.sessionId ?? t.sessionId, method, params });
	}
	async handle({ id, method, params, sessionId }) {
		try {
			const result = await this.command(method, params, sessionId);
			this.send({ id, sessionId, result: result ?? {} });
		} catch (e) {
			this.send({ id, sessionId, error: { message: String(e.message || e) } });
		}
	}
	async command(method, params, sessionId) {
		if (!sessionId) {
			if (!BROWSER_LEVEL.has(method)) return deny(method, "browser-level command");
			switch (method) {
				case "Browser.getVersion":
					return { protocolVersion: "1.3", product: "Chrome/Extension-Bridge", userAgent: "Cerea/0" };
				case "Browser.setDownloadBehavior":
					return {};
				case "Target.setAutoAttach":
					this.autoAttach = true;
					await Promise.all([...this.attachable].map((id) => this.attach(id).catch(() => {})));
					return {};
				case "Target.getTargetInfo":
					return {};
				case "Target.createTarget": {
					await ensureGroup();
					const tab = await chrome.tabs.create({
						url: params?.url,
						windowId: groupWindowId,
						active: !this.options.background && !params?.background,
					});
					await chrome.tabs.group({ tabIds: [tab.id], groupId });
					this.claim(tab);
					const t = await this.attach(tab.id);
					return { targetId: t.targetInfo.targetId };
				}
				case "Target.closeTarget": {
					const entry = [...this.targets].find(([, t]) => t.targetInfo.targetId === params?.targetId);
					if (!entry || !(await inGroup(entry[0]))) return { success: false };
					await chrome.tabs.remove(entry[0]);
					return { success: true };
				}
			}
		}
		const entry = [...this.targets].find(
			([, t]) => t.sessionId === sessionId || t.childSessionIds.has(sessionId)
		);
		if (!entry) throw new Error(`No tab found for sessionId: ${sessionId}`);
		const [tabId, target] = entry;
		if (!TAB_ALLOW.has(method)) return deny(method, "not on the allowlist");
		if (!(await inGroup(tabId))) {
			await this.release(tabId);
			return deny(method, "tab left the Cerea group");
		}
		if (method === "Page.bringToFront" && this.options.background) return {};
		return await chrome.debugger.sendCommand(
			target.sessionId === sessionId ? { tabId } : { tabId, sessionId },
			method,
			params
		);
	}
}
function deny(method, why) {
	denied.push(method);
	sendFrame({ t: "denied", d: method });
	throw new Error(`denied: ${method} (${why})`);
}

// ---- Chrome events ----
chrome.debugger.onEvent.addListener((source, method, params) => {
	const o = owned.get(source.tabId);
	if (o && o.session.targets.has(source.tabId)) o.session.cdpEvent(source, method, params);
});
chrome.debugger.onDetach.addListener((source) => {
	const o = owned.get(source.tabId);
	if (o) void o.session.release(source.tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
	const o = owned.get(tabId);
	if (o) void o.session.release(tabId);
});
// A tab that Chrome opened from a group tab joins the group by itself; a tab the user drags in
// is shared, one dragged out is released at once (and checked again on every command).
chrome.tabs.onCreated.addListener(async (tab) => {
	if (groupId < 0) return;
	if (tab.groupId !== groupId) {
		if (tab.openerTabId === undefined || !(await inGroup(tab.openerTabId))) return;
		await chrome.tabs.group({ tabIds: [tab.id], groupId }).catch(() => {});
	}
	for (const s of sessions.values()) s.claim(await chrome.tabs.get(tab.id));
});
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
	if (info.groupId === undefined) return;
	if (info.groupId === groupId) {
		for (const s of sessions.values()) s.claim(tab);
	} else {
		const o = owned.get(tabId);
		if (o) await o.session.release(tabId);
	}
});

// ---- the Cerea link: frames {sid, t: "open"|"msg"|"close", options?, d?} ----
function onFrame(f) {
	if (f.t === "open") {
		const s = new Session(f.sid, f.options || {});
		sessions.set(f.sid, s);
		ensureGroup().then(async () => {
			for (const t of await chrome.tabs.query({ groupId })) s.claim(t);
			sendFrame({ sid: f.sid, t: "ready" });
		});
	} else if (f.t === "msg") {
		const s = sessions.get(f.sid);
		if (s) void s.handle(JSON.parse(f.d));
	} else if (f.t === "close") {
		const s = sessions.get(f.sid);
		sessions.delete(f.sid);
		if (s) for (const id of [...s.attachable, ...s.targets.keys()]) void s.release(id);
	}
}
async function connect() {
	const cfg = await (await fetch(chrome.runtime.getURL("config.json"))).json();
	await ensureGroup(); // when the extension opens
	link = new WebSocket(cfg.linkUrl);
	link.onopen = () => {
		sendFrame({ t: "hello", groupId });
		setInterval(() => sendFrame({ t: "ping" }), 20000);
	};
	link.onmessage = (m) => onFrame(JSON.parse(m.data));
	link.onclose = () => {
		for (const [sid, s] of sessions) for (const id of [...s.attachable]) void s.release(id);
		sessions.clear();
		setTimeout(connect, 1000);
	};
}
connect();
