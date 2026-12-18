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

One call is in flight at a time: calls from several threads are made in turn.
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

_lock = threading.Lock()
_seq: dict[str, int] = {}
#: The daemon installs these: they stop and restart the run's clock around a wait.
_pause = lambda: None  # noqa: E731
_resume = lambda: None  # noqa: E731


def _active_run() -> str | None:
    try:
        with open(os.path.join(BRIDGE_DIR, "active")) as f:
            return f.read().strip() or None
    except OSError:
        return None


def _write_atomic(path: str, data: bytes) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def _roundtrip(body: dict) -> dict:
    run = _active_run()
    if run is None:
        raise ToolsUnavailable("tools are not available in this run")
    with _lock:
        n = _seq.get(run, 0) + 1
        _seq[run] = n
        if len(_seq) > 8:  # only the current run matters
            for old in builtins.list(_seq):
                if old != run:
                    del _seq[old]
        payload = json.dumps({**body, "id": n}).encode()
        if len(payload) > MAX_REQUEST_BYTES:
            raise ToolLimit(f"the call's arguments are too large ({len(payload)} bytes)")
        req = os.path.join(BRIDGE_DIR, f"req-{run}-{n}.json")
        res = os.path.join(BRIDGE_DIR, f"res-{run}-{n}.json")
        _write_atomic(req, payload)
        _pause()
        try:
            delay = _POLL_START
            while not os.path.exists(res):
                if _active_run() != run:
                    raise ToolsUnavailable("the run ended before the call was answered")
                time.sleep(delay)
                delay = min(_POLL_MAX, delay * 1.5)
            try:
                with open(res, "rb") as f:
                    reply = json.loads(f.read())
            except ValueError as exc:
                raise ToolError(f"the chat's answer could not be read ({exc})") from exc
        finally:
            _resume()
            for path in (req, res):
                try:
                    os.unlink(path)
                except OSError:
                    pass
    if not isinstance(reply, dict):
        raise ToolError("the chat's answer was not understood")
    return reply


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
