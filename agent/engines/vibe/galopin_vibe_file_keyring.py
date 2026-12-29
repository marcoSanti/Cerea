"""One Mistral sign-in for every Vibe on a Linux computer that has no system keyring.

Vibe keeps a sign-in in the system keyring, and without one in files of its VIBE_HOME.
galopin runs Vibe with a VIBE_HOME of its own, so those files would be another sign-in for
each. galopin names this module in PYTHON_KEYRING_BACKEND, and Vibe loads it when it first
looks for a keyring. To Vibe it is still "no keyring" (a kind of keyring's fail backend), so
Vibe uses its own file store, locks included, but on the files of the user's own Vibe:

- the account sign-in is ~/.vibe/oidc_tokens.json;
- an API key is the one in ~/.vibe/.env, read without loading that file into the
  environment, which Vibe hands to every command.

Nothing here prints or logs a secret.
"""

import os
from pathlib import Path

import keyring.backends.fail
from keyring.errors import KeyringError, PasswordDeleteError

_API_KEY = ("ai.mistral.vibe", "MISTRAL_API_KEY")


def _home() -> Path:
    return Path(os.path.expanduser("~")) / ".vibe"


def _share_the_account() -> None:
    from vibe.core import paths

    paths.OIDC_TOKENS_FILE._resolver = lambda: _home() / "oidc_tokens.json"


def _leave_the_environment() -> None:
    """The commands Vibe runs, and their Pythons, have no use for this module. (`vibe`
    itself starts its app server without looking for a keyring, so both variables are
    still there for the process that needs them.)"""
    os.environ.pop("PYTHON_KEYRING_BACKEND", None)
    here = os.path.dirname(os.path.abspath(__file__))
    rest = [p for p in os.environ.get("PYTHONPATH", "").split(os.pathsep) if p and p != here]
    if rest:
        os.environ["PYTHONPATH"] = os.pathsep.join(rest)
    else:
        os.environ.pop("PYTHONPATH", None)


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


class Keyring(keyring.backends.fail.Keyring):
    def get_password(self, service, username, msg=None):
        if (service, username) != _API_KEY:
            return super().get_password(service, username)
        from dotenv import dotenv_values

        path = _env_file()
        return (dotenv_values(path).get(username) or None) if path else None

    def set_password(self, service, username, password):
        if (service, username) != _API_KEY:
            return super().set_password(service, username, password)
        from dotenv import set_key

        path = _env_file(create=True)
        set_key(path, username, password)
        path.chmod(0o600)

    def delete_password(self, service, username):
        if (service, username) == ("vibe", _API_KEY[1]):
            # the service's old name, which a sign-out clears too: an error other than
            # "not there" would make it report the key as not removed
            raise PasswordDeleteError("not found")
        if (service, username) != _API_KEY:
            return super().delete_password(service, username)
        if self.get_password(service, username) is None:
            raise PasswordDeleteError("not found")
        from dotenv import unset_key

        unset_key(_env_file(), username)


_share_the_account()
_leave_the_environment()
