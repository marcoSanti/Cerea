"""The keyring galopin gives Vibe on a Linux computer that has none.

Vibe keeps a Mistral sign-in in the system keyring, and without one in files of its
VIBE_HOME. galopin runs Vibe with a VIBE_HOME of its own, so those files would be another
sign-in for each of them. This backend keeps the sign-in where the user's own Vibe keeps it
on such a computer (~/.vibe, files of mode 600, in Vibe's own format), so that
`vibe --setup`, `galopin launch vibe` and the agent sessions share one, as they share a
keyring elsewhere. An API key is read from ~/.vibe/.env without loading that file into the
environment, which Vibe hands to every command.

Nothing here prints or logs a secret.
"""

import json
import os
import threading
from pathlib import Path

from keyring.backend import KeyringBackend
from keyring.errors import KeyringError, PasswordDeleteError

_ACCOUNT = ("ai.mistral.vibe.oidc", "cli-oidc:v1:tokens")
_ENTRIES = (_ACCOUNT[1], _ACCOUNT[1] + ":fallback")
_API_KEY = ("ai.mistral.vibe", "MISTRAL_API_KEY")


def _home() -> Path:
    return Path(os.path.expanduser("~")) / ".vibe"


def _tokens():
    from vibe.utils.token_store import FileTokenStore

    return FileTokenStore(lambda: _home() / "oidc_tokens.json", recover_corrupt_on_write=True)


def _expiry(raw: str) -> float:
    try:
        return float(json.loads(raw)["expires_at"])
    except (ValueError, KeyError, TypeError):
        return 0.0


def _env_file(create: bool = False) -> Path | None:
    path = _home() / ".env"
    if path.is_symlink() or (path.exists() and not path.is_file()):
        if create:
            raise KeyringError("~/.vibe/.env is not a regular file")
        return None
    if create:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600, exist_ok=True)
        path.chmod(0o600)
    return path if path.exists() else None


class Keyring(KeyringBackend):
    priority = 1

    def __init__(self) -> None:
        super().__init__()
        # Anything else Vibe would store lives as long as the process.
        self._others: dict[tuple[str, str], str] = {}
        self._lock = threading.RLock()

    # Vibe files the account under the plain entry when it finds no keyring, and under the
    # fallback one when the keyring is locked: the newer one counts.
    def _account(self, store) -> str | None:
        found = [raw for raw in map(store.get, _ENTRIES) if raw is not None]
        return max(found, key=_expiry) if found else None

    def get_password(self, service: str, username: str) -> str | None:
        slot = (service, username)
        with self._lock:
            if slot == _ACCOUNT:
                return self._account(_tokens())
            if slot == _API_KEY:
                from dotenv import dotenv_values

                path = _env_file()
                return (dotenv_values(path).get(username) or None) if path else None
            return self._others.get(slot)

    def set_password(self, service: str, username: str, password: str) -> None:
        slot = (service, username)
        with self._lock:
            if slot == _ACCOUNT:
                store = _tokens()
                store.set(_ENTRIES[0], password)
                store.delete(_ENTRIES[1])
            elif slot == _API_KEY:
                from dotenv import set_key

                path = _env_file(create=True)
                set_key(path, username, password)
                path.chmod(0o600)
            else:
                self._others[slot] = password

    def delete_password(self, service: str, username: str) -> None:
        slot = (service, username)
        with self._lock:
            if self.get_password(service, username) is None:
                raise PasswordDeleteError("not found")
            if slot == _ACCOUNT:
                store = _tokens()
                for entry in _ENTRIES:
                    store.delete(entry)
            elif slot == _API_KEY:
                from dotenv import unset_key

                unset_key(_env_file(), username)
            else:
                del self._others[slot]
