# Seeds or verifies a user's data through the chat's own HTTP API. Not run on its own:
# signin_check.py execs it (AFTER_SIGNIN) once the throwaway user is signed in, so `client`,
# `origin`, `step` and `os` are in scope. upgrade-check.sh runs it twice: SEED_MODE=seed on the old
# release, SEED_MODE=verify on the upgraded one; SEED_STATE is the JSON file that carries the ids.
import base64
import hashlib
import json
import time

MODE = os.environ["SEED_MODE"]
STATE = os.environ["SEED_STATE"]
CHAT = f"{origin}/chat"
MODEL = "upgchk/chat"
NOTE = b"Upgrade check attachment: the quick brown fox jumps over the lazy dog.\n"
KB_DOC = b"Upgrade check knowledge: the capital of Upgradeland is Migrationville.\n"
PROJECT_NAME = "Upgrade check project"
KB_NAME = "Upgrade check base"


def ok(response, what):
    assert response.status_code in (200, 201), f"{what}: {response.status_code} {response.text[:300]}"
    return response


def unwrap(response):
    body = response.json()  # superjson answers {json: ..., meta: ...}
    return body["json"] if isinstance(body, dict) and "json" in body and "meta" in body else body


def api(method, path, **kw):
    kw.setdefault("headers", {})["origin"] = origin  # the chat refuses a form post without one
    return ok(client.request(method, f"{CHAT}{path}", **kw), f"{method} {path}")


def new_chat(**extra):
    created = api("POST", "/conversation", json={"model": MODEL, **extra}).json()
    return created["conversationId"]


def conversation(cid):
    return unwrap(api("GET", f"/api/v2/conversations/{cid}"))


def send(cid, text, files=()):
    """One turn, read to the end of its stream (the answer comes from the stand-in upstream)."""
    root = conversation(cid)
    last = [m for m in root["messages"] if m["from"] == "assistant"]
    parent = (last[-1] if last else {"id": root["rootMessageId"]})["id"]
    form = [("data", (None, json.dumps({"inputs": text, "id": parent, "is_retry": False})))]
    for name, data, mime in files:
        form.append(("files", (f"base64;{name}", base64.b64encode(data), mime)))
    with client.stream("POST", f"{CHAT}/conversation/{cid}", files=form, headers={"origin": origin}, timeout=120) as r:
        assert r.status_code == 200, f"send: {r.status_code} {r.read()[:300]}"
        r.read()
    for _ in range(30):  # the stored answer may land a moment after the stream ends
        msgs = conversation(cid)["messages"]
        if any(m["from"] == "assistant" and m.get("content") for m in msgs[-2:]):
            return msgs
        time.sleep(1)
    raise AssertionError(f"no answer stored for {text!r}: {json.dumps(msgs)[-600:]}")


if MODE == "seed":
    state = {}
    # 1. a chat with two turns and an attached file
    state["chat"] = cid = new_chat()
    send(cid, "First question of the upgrade check", [("notes.txt", NOTE, "text/plain")])
    send(cid, "Second question of the upgrade check")
    state["chat_texts"] = [m["content"] for m in conversation(cid)["messages"] if m["from"] == "user"]
    state["note_sha"] = hashlib.sha256(NOTE).hexdigest()
    print("seeded chat", cid)

    # 2. a knowledge base with a file
    base = api("POST", "/api/v2/gateway/vector_stores", json={"name": KB_NAME, "embedding_model": "upgchk/embed"}).json()
    state["kb"] = base["id"]
    up = api("POST", "/api/v2/gateway/files", files={"file": ("kb-note.txt", KB_DOC, "text/plain")}).json()
    attached = api("POST", f"/api/v2/gateway/vector_stores/{base['id']}/files", json={"file_id": up["id"]}).json()
    state["kb_doc"] = attached["id"]
    for _ in range(60):  # indexing runs behind the answer
        docs = api("GET", f"/api/v2/gateway/vector_stores/{base['id']}/files").json()["data"]
        if next(d for d in docs if d["id"] == attached["id"]).get("status") in ("ready", "failed"):
            break
        time.sleep(1)
    assert next(d for d in docs if d["id"] == attached["id"]).get("status") == "ready", docs
    print("seeded knowledge base", base["id"], "with", attached.get("filename"))

    # 3. a project (linked to the knowledge base) with a chat
    project = api(
        "POST", "/api/v2/projects",
        json={"name": PROJECT_NAME, "instructions": "Answer briefly.", "knowledgeBaseIds": [base["id"]]},
    ).json()
    project = project.get("data", project)
    state["project"] = project["id"]
    state["project_chat"] = pid = new_chat(projectId=project["id"])
    send(pid, "A question inside the project")
    print("seeded project", project["id"], "with chat", pid)
    json.dump(state, open(STATE, "w"))
    print("SEED_OK")
else:
    state = json.load(open(STATE))

    # the chat: its title, both turns, the answers, the model, and the attached file's bytes
    conv = conversation(state["chat"])
    assert conv["model"] == MODEL or conv.get("modelId") == MODEL, conv.get("model")
    users = [m["content"] for m in conv["messages"] if m["from"] == "user"]
    assert users == state["chat_texts"], users
    answers = [m for m in conv["messages"] if m["from"] == "assistant"]
    assert len(answers) == 2 and all("Seeded reply" in m["content"] for m in answers), answers
    served = api("GET", f"/conversation/{state['chat']}/output/{state['note_sha']}")
    assert served.content == NOTE, served.content[:100]
    listed = unwrap(api("GET", "/api/v2/conversations"))
    ids = {c.get("id") or c.get("_id") for c in (listed.get("conversations") if isinstance(listed, dict) else listed)}
    assert state["chat"] in ids and state["project_chat"] in ids, "a seeded chat is missing from the list"
    print("verified chat: 2 turns, 2 answers, attachment bytes intact")

    # the knowledge base and its file
    base = api("GET", f"/api/v2/gateway/vector_stores/{state['kb']}").json()
    assert base["name"] == KB_NAME, base
    docs = api("GET", f"/api/v2/gateway/vector_stores/{state['kb']}/files").json()["data"]
    doc = next(d for d in docs if d["id"] == state["kb_doc"])
    assert doc["filename"] == "kb-note.txt", doc
    assert doc.get("status") == "ready", f"the file is not indexed: {doc}"
    got = api("GET", f"/api/v2/gateway/vector_stores/{state['kb']}/files/{state['kb_doc']}/download")
    assert got.content == KB_DOC, got.content[:100]
    print("verified knowledge base: file listed, original bytes intact;", {k: v for k, v in doc.items() if k in ("status", "error", "detail", "message", "chunks")})

    # the project, its link and its chat
    projects = api("GET", "/api/v2/projects").json()["data"]
    project = next(p for p in projects if p["id"] == state["project"])
    assert project["name"] == PROJECT_NAME, project
    pconv = conversation(state["project_chat"])
    assert pconv["projectId"] == state["project"], pconv.get("projectId")
    assert any("inside the project" in m["content"] for m in pconv["messages"] if m["from"] == "user")
    print("verified project and its chat")
    print("SEED_OK")
