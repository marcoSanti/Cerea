"""A tiny OpenAI-compatible upstream for upgrade-check.sh: chat completions (streamed or not), embeddings
and a models list. Standard library only. Usage: upgrade_stub.py PORT"""

import hashlib
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DIM = 384


def vector(text: str) -> list[float]:
    digest = hashlib.sha256(text.encode()).digest()
    return [(digest[i % len(digest)] - 128) / 128 for i in range(DIM)]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def _send(self, body: bytes, ctype="application/json", status=200):
        self.send_response(status)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        models = [{"id": "upgchk-chat", "object": "model"}, {"id": "upgchk-embed", "object": "model"}]
        self._send(json.dumps({"object": "list", "data": models}).encode())

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if self.path.endswith("/embeddings"):
            inputs = body.get("input")
            inputs = [inputs] if isinstance(inputs, str) else inputs
            data = [{"object": "embedding", "index": i, "embedding": vector(str(t))} for i, t in enumerate(inputs)]
            usage = {"prompt_tokens": 1, "total_tokens": 1}
            return self._send(json.dumps({"object": "list", "data": data, "model": body.get("model"), "usage": usage}).encode())
        if self.path.endswith("/chat/completions"):
            text = "Seeded reply from the upgrade check."
            usage = {"prompt_tokens": 5, "completion_tokens": 7, "total_tokens": 12}
            base = {"id": "chatcmpl-upgchk", "created": 1, "model": body.get("model", "upgchk-chat")}
            if not body.get("stream"):
                msg = {"role": "assistant", "content": text}
                out = {**base, "object": "chat.completion", "choices": [{"index": 0, "message": msg, "finish_reason": "stop"}], "usage": usage}
                return self._send(json.dumps(out).encode())
            chunks = [
                {**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None}]},
                {**base, "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": usage},
            ]
            payload = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
            return self._send(payload.encode(), "text/event-stream")
        self._send(b"{}", status=404)


ThreadingHTTPServer(("0.0.0.0", int(sys.argv[1])), Handler).serve_forever()
