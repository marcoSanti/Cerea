# Prints the key of one of the user's own Vibe providers, for Vibe to use (its
# credential_command): from the .env of the user's own Vibe, else the system keyring, where
# Vibe itself looks. This way the key is never in the environment Vibe hands to its commands.
# argv: the user's Vibe home, the name of the variable.
import sys
from pathlib import Path


def find(home, name):
    from dotenv import dotenv_values

    path = Path(home) / ".env"
    if path.is_file() and (value := dotenv_values(path).get(name)):
        return value
    import keyring

    try:
        return keyring.get_password("ai.mistral.vibe", name)
    except Exception:
        return None


if __name__ == "__main__":
    if not (key := find(sys.argv[1], sys.argv[2])):
        sys.exit(f"no {sys.argv[2]} in {sys.argv[1]}/.env or the system keyring")
    print(key)
