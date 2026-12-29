# Prints, as one line of JSON, the user's own models for galopin's Vibe:
# - what Mistral offers on the plan of the signed-in account: Vibe's own list, asked for and
#   cached with Vibe's own code (its credentials, never printed);
#     "models": [...], "locked": [ids that need a higher plan], "cached": bool, or "error"
# - the other providers in the user's own Vibe config, with their models.
#     "user": {"providers": TOML, "models": [...], "skipped": [reasons]}
# argv: the API's base address ("" without a sign-in), the user's Vibe home, own_key.py's path,
# the name of galopin's own provider.
import asyncio
import json
import re
import sys
from pathlib import Path
from types import SimpleNamespace


def fields(entry, payload):
    levels = entry.parameters.reasoning is not None
    return {
        "id": entry.id,
        "label": entry.label,
        "aliases": entry.aliases,
        "context": payload["max_context_length"] or 0,
        "threshold": payload["auto_compact_threshold"] or 0,
        "images": bool(payload["supports_images"]),
        "temperature": entry.parameters.temperature,
        "levels": payload["thinking_levels"] if levels else [],
        "thinking": payload["thinking"] if levels else "",
    }


async def look(base):
    from vibe.app_server._model_catalog_service import ModelCatalogKey
    from vibe.core.config.layers.model_catalog import _catalog_model_payload
    from vibe.core.model_catalog import load_cached_model_catalog, store_cached_model_catalog
    from vibe.core.model_catalog.client import fetch_model_catalog
    from vibe.core.platform_auth._mistral import (
        MistralCredentials,
        default_platform_credentials,
        resolve_principal,
    )

    credentials = default_platform_credentials("MISTRAL_API_KEY")
    account = await resolve_principal(MistralCredentials(SimpleNamespace(api_base=base), credentials))
    if account is None:
        return {"error": "sign-in"}
    key = ModelCatalogKey(account, base, credentials)
    catalog = await fetch_model_catalog(base, credentials)
    cached = catalog is None
    if cached:
        held = load_cached_model_catalog(key.disk_key)
        if held is None:
            return {"error": "unavailable"}
        catalog = held[0]
    elif key.is_current():
        store_cached_model_catalog(key.disk_key, catalog)
    models, locked = [], []
    for entry in catalog.models:
        payload = _catalog_model_payload(entry)
        if payload is None:
            continue
        if payload["requires"] is not None:
            locked.append(entry.id)
        else:
            models.append(fields(entry, payload))
    return {"models": models, "locked": locked, "cached": cached}


def read_user_config(home, skipped):
    import tomllib

    from vibe.core.config.models import normalize_model_configs

    providers, models = {}, {}
    for path in [home / "config.toml", *sorted((home / "config.d").glob("*.toml"))]:
        if not path.is_file():
            continue
        try:
            data = tomllib.loads(path.read_text(encoding="utf-8"))
            listed = normalize_model_configs(data.get("models")) or {}
        except Exception as exc:  # not its text: a config can hold a secret
            skipped.append(f"those in {path}, which could not be read ({type(exc).__name__})")
            continue
        for p in data.get("providers") or []:
            if isinstance(p, dict) and isinstance(p.get("name"), str):
                providers[p["name"]] = p
        models |= listed
    return providers, models


def user_models(home, key_script, reserved):
    import runpy

    import tomlkit
    from vibe.core.config.models import ModelConfig, ProviderConfig

    find_key = runpy.run_path(key_script)["find"]
    skipped = []
    providers, models = read_user_config(home, skipped)
    kept = {"llamacpp": None}  # Vibe's own, defined without the user
    models = {a: m for a, m in models.items() if isinstance(m, dict) and isinstance(m.get("provider"), str)}
    used = {m["provider"] for m in models.values()}
    for name, raw in providers.items():
        # Mistral has its own list, and galopin's name is taken.
        if name in ("mistral", reserved) or name not in used:
            continue
        try:
            provider = ProviderConfig.model_validate(raw)
        except ValueError:
            skipped.append(f"{name}: its settings are not valid")
            continue
        raw = {k: v for k, v in raw.items() if k in ProviderConfig.model_fields}
        var = provider.api_key_env_var
        if var and not provider.uses_vertex and not provider.credential_command:
            if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", var):
                skipped.append(f"{name}: api_key_env_var must be the name of a variable")
                continue
            try:
                key = find_key(str(home), var)
            except Exception as exc:
                skipped.append(f"{name}: {home}/.env could not be read ({type(exc).__name__})")
                continue
            if not key:
                # not the name: it can be the key itself, put there by mistake
                skipped.append(f"{name}: the key named in api_key_env_var is not in {home}/.env or the system keyring")
                continue
            raw.pop("api_key_env_var")
            raw["credential_command"] = [sys.executable, "-I", key_script, str(home), var]
        kept[name] = raw
    out = []
    for alias, raw in models.items():
        if raw["provider"] not in kept:
            continue
        provider = raw["provider"]
        values = {k: v for k, v in raw.items() if v is not None and k != "requires" and k in ModelConfig.model_fields}
        try:
            model = ModelConfig.model_validate(values)
        except ValueError:
            skipped.append(f"{provider}: the settings of {alias} are not valid")
            continue
        new = f"{provider}/{alias}"
        entry = {
            "name": model.name,
            "provider": provider,
            "alias": new,
            "display_name": f"{model.display_name or alias} (your {provider} provider)",
        }
        entry |= {k: v for k, v in values.items() if k not in entry}
        curated = model.thinking_levels_curated
        out.append({
            "id": model.name,
            "alias": new,
            "toml": tomlkit.dumps({"models": [entry]}),
            "levels": model.thinking_levels if curated else [],
        })
    tables = [p for p in kept.values() if p is not None]
    return {"providers": tomlkit.dumps({"providers": tables}) if tables else "", "models": out, "skipped": skipped}


def main():
    base, home, key_script, reserved = sys.argv[1:5]
    out = {}
    if base:
        try:
            out = asyncio.run(asyncio.wait_for(look(base), 15))
        except Exception as exc:
            out = {"error": type(exc).__name__}
    try:
        out["user"] = user_models(Path(home), key_script, reserved)
    except Exception as exc:
        out["user"] = {"providers": "", "models": [], "skipped": [f"all of them ({type(exc).__name__})"]}
    print(json.dumps(out))


main()
