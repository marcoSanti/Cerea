// Stand-in for the Cerea machine link (spike 2). It keeps no copy of Playwright's relay: it
//  - gets the connect URL from the fake launcher (POST /announce),
//  - opens a WebSocket to the mcpRelayUrl in it (the endpoint the unmodified Playwright MCP serves),
//  - and carries every message, as an opaque string, to the extension over its own link and back.
// Frames to the extension: {sid, t: "open", options} {sid, t: "msg", d} {sid, t: "close"}.
// A configurable one-way delay is applied to each direction of the extension link.
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";

export async function startTunnel({ delayMs = 0 } = {}) {
	let delay = delayMs;
	let ext = null;
	let extReady;
	const extReadyP = new Promise((r) => (extReady = r));
	const sessions = new Map(); // sid -> { relay, ready }
	let nextSid = 1;
	const announced = [];
	const rawReplies = new Map();
	const denied = []; // cumulative: methods the extension refused
	let rawId = 1e6;
	const stats = fresh();
	function fresh() {
		return { toExtension: 0, byMethod: {}, events: 0 };
	}
	const toExt = (f) => {
		const s = JSON.stringify(f);
		const sock = ext;
		setTimeout(() => sock && sock.readyState === 1 && sock.send(s), delay);
	};

	function openSession(url, argv) {
		const u = new URL(url);
		const q = u.searchParams;
		const options = {
			protocolVersion: Number(q.get("protocolVersion")),
			clientName: JSON.parse(q.get("client") || "{}").name,
			tabGroup: q.get("tabGroup") === "false" ? false : { title: q.get("tabGroupTitle"), color: q.get("tabGroupColor") },
			background: q.get("background") === "true",
			closeTabsOnDisconnect: q.get("closeTabsOnDisconnect") === "true",
			resumeSession: q.get("resumeSession") === "true",
			hasToken: q.has("token"),
		};
		const relayUrl = q.get("mcpRelayUrl"); // ws://127.0.0.1:<port>/extension/<uuid>
		const sid = nextSid++;
		const relay = new WebSocket(relayUrl);
		const sess = { sid, relay, options, relayUrl, buffered: [] };
		sessions.set(sid, sess);
		announced.push({ argv, options, relayUrl: relayUrl.replace(/\d+\/extension\/.*/, "<port>/extension/<uuid>") });
		relay.on("open", () => toExt({ sid, t: "open", options }));
		// Playwright -> extension: opaque string, counted only for the harness
		relay.on("message", (data) => {
			const d = data.toString();
			stats.toExtension++;
			try {
				const m = JSON.parse(d);
				const k = m.method || "?";
				stats.byMethod[k] = (stats.byMethod[k] || 0) + 1;
			} catch {}
			toExt({ sid, t: "msg", d });
		});
		relay.on("close", () => {
			toExt({ sid, t: "close" });
			sessions.delete(sid);
		});
		relay.on("error", () => {});
		return sid;
	}

	const server = http.createServer((req, res) => {
		if (req.method === "POST" && req.url === "/announce") {
			let body = "";
			req.on("data", (c) => (body += c));
			req.on("end", () => {
				const { url, argv } = JSON.parse(body);
				openSession(url, argv);
				res.end("ok");
			});
		} else if (req.url === "/stats") res.end(JSON.stringify(stats));
		else {
			res.statusCode = 404;
			res.end();
		}
	});
	const wss = new WebSocketServer({ server, path: "/link" });
	wss.on("connection", (sock) => {
		ext = sock;
		sock.on("message", (data) => {
			const f = JSON.parse(data.toString());
			const deliver = () => {
				if (f.t === "hello") extReady(f);
				else if (f.t === "denied") denied.push(f.d);
				else if (f.t === "msg") {
					const m = JSON.parse(f.d);
					if (m.id >= 1e6) return void rawReplies.set(m.id, m); // reply to a test injection
					const s = sessions.get(f.sid);
					if (s && s.relay.readyState === 1) s.relay.send(f.d);
					else if (s) s.buffered.push(f.d);
				}
			};
			setTimeout(deliver, delay);
		});
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const port = server.address().port;
	return {
		ctl: `127.0.0.1:${port}`,
		linkUrl: `ws://127.0.0.1:${port}/link`,
		waitForExtension: () => extReadyP,
		setDelay: (d) => (delay = d),
		reset: () => Object.assign(stats, fresh()),
		stats: () => ({ ...stats, byMethod: { ...stats.byMethod } }),
		denied,
		announced,
		sessionCount: () => sessions.size,
		// test hook: what a compromised server could send straight to the extension, bypassing Playwright
		async rawCall(sid, method, params, sessionId) {
			const id = ++rawId;
			toExt({ sid, t: "msg", d: JSON.stringify({ id, method, params, sessionId }) });
			for (let i = 0; i < 100 && !rawReplies.has(id); i++) await new Promise((r) => setTimeout(r, 30));
			return rawReplies.get(id) ?? { timeout: true };
		},
		firstSid: () => [...sessions.keys()][0],
		close: () => new Promise((r) => (wss.close(), server.close(r))),
	};
}
