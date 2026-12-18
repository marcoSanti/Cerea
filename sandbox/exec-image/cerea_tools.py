"""tools: call the conversation's tools from code (ADR 0141, code mode).

    tools.list()                    # [{"name", "description", "parameters"}, ...]
    tools.call("name", a=1, b="x")  # the tool's structured result, or its text
    await tools.acall("name", a=1)  # the same, for code that awaits

Every call is made by the chat server as the person, through the same path a call of the model's
own takes: the same tools the turn offers, the same approval cards, the same audit. This process has
no network and holds no credential. A request is a file in the sandbox's bridge folder that the chat
reads and answers; nothing here can reach a connector.

A call that is refused, declined, over a limit or that fails raises a subclass of `ToolError` with
the message the tool or the chat gave. While a call waits (the tool is working, or the person is
deciding on its approval card) the run's time limit does not run.

Calls may overlap (several threads, or `asyncio.gather` over `acall`): the chat answers up to four\nat a time and the rest wait their turn.
"""

from __future__ import annotations

import asyncio
import builtins
import json
import os
import threading
import time

BRIDGE_DIR = os.environ.get("EXECD_BRIDGE_DIR", "/workspace/.bridge")
#: A request must fit the manager's cap on what one command may print (1 MiB at most).
MAX_REQUEST_BYTES = 900_000
_POLL_START = 0.02
_POLL_MAX = 0.2


class ToolError(Exception):
    """A tool call that did not return a result. The message is the tool's or the chat's own."""


class ToolsUnavailable(ToolError):
    """This run has no connection to the chat's tools."""


class ToolRefused(ToolError):
    """The tool is not one this turn can use (not offered, blocked, or the turn is in plan mode)."""


class ToolDeclined(ToolError):
    """The person declined the call on its approval card, or did not answer in time."""


class ToolLimit(ToolError):
    """The run reached a limit: calls, bytes, or time spent waiting."""


_KINDS = {
    "unavailable": ToolsUnavailable,
    "refused": ToolRefused,
    "declined": ToolDeclined,
    "limit": ToolLimit,
}

_state = threading.Lock()
_seq = 0
_inflight = 0
#: The run this module answers to. The chat names it, the daemon sets it before the code starts, and
#: the chat only serves requests that carry it: nothing the code writes can claim another run.
_run: str | None = None
#: The daemon installs these: they stop and restart the run's clock while calls are waiting.
_pause = lambda: None  # noqa: E731
_resume = lambda: None  # noqa: E731


def _active() -> bool:
    """The chat marks a run live by writing its id here, and removes it when the run ends."""
    if _run is None:
        return False
    try:
        with open(os.path.join(BRIDGE_DIR, "active")) as f:
            return f.read().strip() == _run
    except OSError:
        return False


def _write_atomic(path: str, data: bytes) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def _roundtrip(body: dict) -> dict:
    global _seq, _inflight
    if not _active():
        raise ToolsUnavailable("tools are not available in this run")
    run = _run
    payload_probe = json.dumps(body).encode()
    if len(payload_probe) > MAX_REQUEST_BYTES:
        raise ToolLimit(f"the call's arguments are too large ({len(payload_probe)} bytes)")
    with _state:
        _seq += 1
        n = _seq
        _inflight += 1
        if _inflight == 1:
            _pause()
    req = os.path.join(BRIDGE_DIR, f"req-{run}-{n}.json")
    res = os.path.join(BRIDGE_DIR, f"res-{run}-{n}.json")
    try:
        _write_atomic(req, json.dumps({**body, "id": n}).encode())
        delay = _POLL_START
        while not os.path.exists(res):
            if not _active():
                raise ToolsUnavailable("the run ended before the call was answered")
            time.sleep(delay)
            delay = min(_POLL_MAX, delay * 1.5)
        reply = _read_answer(res)
    finally:
        with _state:
            _inflight -= 1
            if _inflight == 0:
                _resume()
        for path in (req, res):
            try:
                os.unlink(path)
            except OSError:
                pass
    if not isinstance(reply, dict):
        raise ToolError("the chat's answer was not understood")
    return reply


def _read_answer(path: str) -> dict:
    """The answer file exists as soon as the chat starts writing it: read until it parses."""
    last: Exception | None = None
    for _ in range(100):
        try:
            with open(path, "rb") as f:
                return json.loads(f.read())
        except ValueError as exc:  # still being written
            last = exc
            time.sleep(0.02)
    raise ToolError(f"the chat's answer could not be read ({last})")


def begin_run(run: str | None) -> None:
    """Called by the daemon before each run: the run this module answers to (None: no tools)."""
    global _run, _seq
    with _state:
        _run = run
        _seq = 0


def _raise_for(reply: dict) -> None:
    if reply.get("ok"):
        return
    kind = _KINDS.get(str(reply.get("kind")), ToolError)
    raise kind(str(reply.get("error") or "the call failed"))


def list() -> builtins.list:  # noqa: A001 - the module's public name
    """The tools this turn offers to code: a list of {"name", "description", "parameters"}."""
    reply = _roundtrip({"op": "list"})
    _raise_for(reply)
    tools = reply.get("tools")
    return tools if isinstance(tools, builtins.list) else []


def call(name: str, /, **arguments):
    """Call a tool by the name `list()` gives. Returns its structured result, or its text."""
    if not isinstance(name, str) or not name:
        raise TypeError("the tool's name must be a string")
    reply = _roundtrip({"op": "call", "name": name, "arguments": arguments})
    _raise_for(reply)
    structured = reply.get("structured")
    return structured if structured is not None else reply.get("text", "")


async def acall(name: str, /, **arguments):
    """`call` for code that awaits: the wait does not block the event loop."""
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, lambda: call(name, **arguments))


async def alist() -> builtins.list:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, list)
