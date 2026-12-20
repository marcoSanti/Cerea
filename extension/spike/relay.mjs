// Cerea browser extension spike (ADR 0149): a CDP relay.
//
// Adapted from Playwright's extension relay (packages/playwright-core/src/tools/mcp/
// cdpRelay.ts, cdpRelayV2.ts and browserModel.ts, as bundled in playwright-core 1.63.0),
// Copyright (c) Microsoft Corporation, licensed under the Apache License, Version 2.0.
// Changes: plain Node/ws instead of Playwright's internal helpers; one listener for both
// sides (/cdp for Playwright MCP, /extension for the browser); no browser launch or connect
// page; the browser side is a Cerea extension that enforces its own limits; a configurable
// one-way delay on the extension link; counters for every CDP method and extension call.
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";

export async function startRelay({ port = 0, delayMs = 0, host = "127.0.0.1" } = {}) {
	let delay = delayMs;
	let cdp = null; // Playwright's socket
	let ext = null; // the extension's socket
	let extReady;
	let extReadyPromise = new Promise((r) => (extReady = r));
	let lastId = 0;
	const callbacks = new Map();
	const knownTabs = new Map(); // tabId -> tab
	const tabSessions = new Map(); // tabId -> { tabId, sessionId, targetInfo, childSessions }
	let autoAttach = false;
	let nextSessionId = 1;

	const stats = fresh();
	function fresh() {
		return {
			cdpFromPlaywright: {}, // CDP methods Playwright sent
			cdpTotal: 0,
			toExtension: {}, // calls relay -> extension, by method (sendCommand by CDP method)
			toExtensionTotal: 0, // = round trips over the extension link
			fromExtensionEvents: 0,
			denied: {}, // calls the extension refused
			deniedErrors: {},
			answeredLocally: {}, // browser-level commands the relay answered itself
		};
	}
	const bump = (o, k) => (o[k] = (o[k] || 0) + 1);

	// ---- extension link, with an artificial one-way delay in both directions ----
	function extSend(obj) {
		const s = JSON.stringify(obj);
		const sock = ext;
		setTimeout(() => sock && sock.readyState === WebSocket.OPEN && sock.send(s), delay);
	}
	function call(method, params) {
		if (!ext) return Promise.reject(new Error("Extension not connected"));
		const id = ++lastId;
		bump(
			stats.toExtension,
			method === "chrome.debugger.sendCommand" ? "sendCommand:" + params[1] : method
		);
		stats.toExtensionTotal++;
		extSend({ id, method, params });
		return new Promise((resolve, reject) => callbacks.set(id, { resolve, reject, method, params }));
	}
	function onExtMessage(raw) {
		const msg = JSON.parse(raw);
		if (msg.id && callbacks.has(msg.id)) {
			const cb = callbacks.get(msg.id);
			callbacks.delete(msg.id);
			if (msg.error) {
				const m = cb.method === "chrome.debugger.sendCommand" ? cb.params[1] : cb.method;
				if (String(msg.error).startsWith("denied:")) bump(stats.denied, m);
				bump(stats.deniedErrors, `${m}: ${msg.error}`);
				cb.reject(new Error(msg.error));
			} else cb.resolve(msg.result);
		} else if (!msg.id) onExtEvent(msg.method, msg.params);
	}

	// ---- the browser model (target emulation), after Playwright's BrowserModel ----
	function emit(message) {
		if (cdp && cdp.readyState === WebSocket.OPEN) cdp.send(JSON.stringify(message));
	}
	function onExtEvent(method, params) {
		stats.fromExtensionEvents++;
		switch (method) {
			case "chrome.debugger.onEvent": {
				const [source, m, p] = params;
				const ts = tabSessions.get(source.tabId);
				if (!ts) return;
				const child = p?.sessionId;
				if (m === "Target.attachedToTarget" && child) ts.childSessions.add(child);
				else if (m === "Target.detachedFromTarget" && child) ts.childSessions.delete(child);
				emit({ sessionId: source.sessionId || ts.sessionId, method: m, params: p });
				break;
			}
			case "chrome.debugger.onDetach":
				detachTab(params[0].tabId);
				break;
			case "chrome.tabs.onCreated": {
				const tab = params[0];
				knownTabs.set(tab.id, tab);
				if (autoAttach) attachTab(tab.id).catch((e) => console.error("attach failed", e.message));
				break;
			}
			case "chrome.tabs.onRemoved":
				knownTabs.delete(params[0]);
				detachTab(params[0]);
				break;
			case "extension.initialized":
				extReady();
				break;
		}
	}
	const attaching = new Map(); // tabId -> promise: a tab announced twice is attached once
	function attachTab(tabId) {
		const existing = tabSessions.get(tabId);
		if (existing) return Promise.resolve(existing);
		if (!attaching.has(tabId))
			attaching.set(
				tabId,
				doAttach(tabId).finally(() => attaching.delete(tabId))
			);
		return attaching.get(tabId);
	}
	async function doAttach(tabId) {
		await call("chrome.debugger.attach", [{ tabId }, "1.3"]);
		const r = await call("chrome.debugger.sendCommand", [{ tabId }, "Target.getTargetInfo"]);
		const sessionId = `cerea-tab-${nextSessionId++}`;
		const ts = { tabId, sessionId, targetInfo: r?.targetInfo, childSessions: new Set() };
		tabSessions.set(tabId, ts);
		emit({
			method: "Target.attachedToTarget",
			params: {
				sessionId,
				targetInfo: { ...r?.targetInfo, attached: true },
				waitingForDebugger: false,
			},
		});
		return ts;
	}
	function detachTab(tabId) {
		const ts = tabSessions.get(tabId);
		if (!ts) return;
		tabSessions.delete(tabId);
		emit({
			method: "Target.detachedFromTarget",
			params: { sessionId: ts.sessionId, targetId: ts.targetInfo?.targetId },
		});
	}
	const findBySession = (sid) => [...tabSessions.values()].find((s) => s.sessionId === sid);

	async function handleCdp(method, params, sessionId) {
		switch (method) {
			case "Browser.getVersion":
				bump(stats.answeredLocally, method);
				return {
					protocolVersion: "1.3",
					product: "Chrome/Cerea-Relay",
					userAgent: "Cerea-Relay/0",
					revision: "0",
					jsVersion: "0",
				};
			case "Browser.setDownloadBehavior":
				bump(stats.answeredLocally, method);
				return {};
			case "Target.setAutoAttach":
				if (sessionId) break; // per-tab: forward
				bump(stats.answeredLocally, method);
				autoAttach = true;
				await Promise.all(
					[...knownTabs.keys()].map((t) =>
						attachTab(t).catch((e) => console.error("attach", e.message))
					)
				);
				return {};
			case "Target.createTarget": {
				const tab = await call("chrome.tabs.create", [{ url: params?.url }]);
				if (tab?.id === undefined) throw new Error("Failed to create tab");
				knownTabs.set(tab.id, tab);
				const ts = await attachTab(tab.id);
				return { targetId: ts.targetInfo?.targetId };
			}
			case "Target.closeTarget": {
				const ts = [...tabSessions.values()].find(
					(s) => s.targetInfo?.targetId === params?.targetId
				);
				if (!ts) return { success: false };
				await call("chrome.tabs.remove", [ts.tabId]);
				return { success: true };
			}
			case "Target.getTargetInfo":
				bump(stats.answeredLocally, method);
				return findBySession(sessionId)?.targetInfo;
			case "Target.getTargets":
				bump(stats.answeredLocally, method);
				return {
					targetInfos: [...tabSessions.values()].map((s) => ({ ...s.targetInfo, attached: true })),
				};
			case "Target.getBrowserContexts":
				bump(stats.answeredLocally, method);
				return { browserContextIds: [] };
		}
		if (!sessionId) {
			// Browser-level command: chrome.debugger needs a tab, so route through any attached one
			// (as Playwright's relay does). The extension's denylist decides.
			const ts = tabSessions.values().next().value;
			if (!ts) throw new Error(`No attached tab to forward browser-level command: ${method}`);
			return call("chrome.debugger.sendCommand", [{ tabId: ts.tabId }, method, params]);
		}
		let ts = findBySession(sessionId);
		let cdpSessionId;
		if (!ts) {
			ts = [...tabSessions.values()].find((s) => s.childSessions.has(sessionId));
			cdpSessionId = sessionId;
		}
		if (!ts) throw new Error(`No tab found for sessionId: ${sessionId}`);
		return call("chrome.debugger.sendCommand", [
			{ tabId: ts.tabId, sessionId: cdpSessionId },
			method,
			params,
		]);
	}

	// ---- servers ----
	const server = http.createServer((req, res) => {
		if (req.url === "/stats") {
			res.setHeader("content-type", "application/json");
			return res.end(
				JSON.stringify({ ...stats, tabs: [...tabSessions.values()].map((s) => s.targetInfo?.url) })
			);
		}
		if (req.url === "/reset" && req.method === "POST") {
			Object.assign(stats, fresh());
			return res.end("ok");
		}
		res.statusCode = 404;
		res.end();
	});
	const wss = new WebSocketServer({ noServer: true });
	server.on("upgrade", (req, socket, head) => {
		const path = new URL(req.url, "http://x").pathname;
		if (path !== "/cdp" && path !== "/extension") return socket.destroy();
		wss.handleUpgrade(req, socket, head, (ws) => {
			if (path === "/extension") {
				if (ext) return ws.close(1000, "Another extension connection already established");
				ext = ws;
				ws.on("message", (d) => {
					const raw = d.toString();
					setTimeout(() => onExtMessage(raw), delay);
				});
				ws.on("close", () => {
					if (ext === ws) ext = null;
					extReadyPromise = new Promise((r) => (extReady = r));
				});
			} else {
				if (!ext) return ws.close(1000, "Extension not connected");
				if (cdp) return ws.close(1000, "Another CDP client already connected");
				cdp = ws;
				ws.on("message", async (d) => {
					const msg = JSON.parse(d.toString());
					stats.cdpTotal++;
					bump(stats.cdpFromPlaywright, msg.method);
					try {
						const result = await handleCdp(msg.method, msg.params, msg.sessionId);
						emit({ id: msg.id, sessionId: msg.sessionId, result: result ?? {} });
					} catch (e) {
						emit({ id: msg.id, sessionId: msg.sessionId, error: { message: e.message } });
					}
				});
				ws.on("close", () => {
					cdp = null;
					autoAttach = false;
					for (const id of [...tabSessions.keys()])
						call("chrome.debugger.detach", [{ tabId: id }]).catch(() => {});
					tabSessions.clear();
				});
			}
		});
	});
	await new Promise((r) => server.listen(port, host, r));
	const p = server.address().port;
	return {
		port: p,
		cdpUrl: `ws://${host}:${p}/cdp`,
		extUrl: `ws://${host}:${p}/extension`,
		statsUrl: `http://${host}:${p}/stats`,
		stats: () => ({
			...JSON.parse(JSON.stringify(stats)),
			tabs: [...tabSessions.values()].map((s) => s.targetInfo?.url),
		}),
		reset: () => Object.assign(stats, fresh()),
		setDelay: (ms) => (delay = ms),
		rawCall: (method, params) => call(method, params), // test hook: what a compromised server could send
		waitForExtension: () => extReadyPromise,
		close: () => new Promise((r) => (wss.clients.forEach((c) => c.terminate()), server.close(r))),
	};
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const delayMs = Number(process.env.DELAY_MS || 0);
	const r = await startRelay({ port: Number(process.env.PORT || 0), delayMs });
	console.log(`cdp ${r.cdpUrl}\nextension ${r.extUrl}\ndelay ${delayMs} ms one-way`);
}
