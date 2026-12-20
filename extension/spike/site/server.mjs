import http from "node:http";

const page = (title, body) =>
	`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const big = () =>
	page(
		"Big page",
		"<h1>Big page</h1><ul>" +
			Array.from(
				{ length: 500 },
				(_, i) => `<li><a href="/item/${i}">Item ${i}</a> <button>Buy ${i}</button></li>`
			).join("") +
			"</ul>"
	);
const form = (msg = "") =>
	page(
		"Form",
		`<h1>Spike form</h1><p id="msg">${msg}</p>
<form method="post" action="/submit">
<label>Name <input id="name" name="name" type="text"></label>
<label>Colour <select id="colour" name="colour"><option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option></select></label>
<label><input id="agree" name="agree" type="checkbox"> I agree</label>
<button type="submit">Send</button></form>
<button id="count" onclick="document.getElementById('n').textContent=++window.n">Count up</button> <span id="n">0</span>
<script>window.n=0</script>
<p><a href="/second" target="_blank">Open second page in a new tab</a></p>
<p><button onclick="window.open('/popup','p','width=420,height=320')">Open popup</button></p>
<p><a href="/big">Big page</a></p>`
	);

export function startSite() {
	const s = http.createServer((req, res) => {
		res.setHeader("content-type", "text/html; charset=utf-8");
		const u = req.url.split("?")[0];
		if (u === "/") return res.end(form());
		if (u === "/big") return res.end(big());
		if (u === "/extras")
			return res.end(
				page(
					"Extras",
					`<h1>Extras</h1><button onclick="alert('hello')">Alert</button> <a href="/file.txt" download>Download</a> <input type="file" id="f"> <input id="q" placeholder="query">`
				)
			);
		if (u === "/file.txt") {
			res.setHeader("content-type", "text/plain");
			res.setHeader("content-disposition", 'attachment; filename="file.txt"');
			return res.end("hello");
		}
		if (u === "/second")
			return res.end(page("Second page", "<h1>Second page</h1><button>Second button</button>"));
		if (u === "/popup")
			return res.end(page("Popup page", "<h1>Popup page</h1><button>Popup button</button>"));
		if (u === "/submit") {
			let b = "";
			req.on("data", (d) => (b += d));
			return req.on("end", () => res.end(form("Submitted: " + b)));
		}
		if (u.startsWith("/item/")) return res.end(page("Item", "<h1>Item</h1>"));
		res.statusCode = 404;
		res.end("not found");
	});
	return new Promise((r) =>
		s.listen(0, "127.0.0.1", () => r({ port: s.address().port, close: () => s.close() }))
	);
}
