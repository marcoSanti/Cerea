# Connecting coding agents with a gateway API key (Cline, VS Code, etc.)

When you generate a personal API key in the gateway console (`/console`), use it
with any OpenAI-compatible or Anthropic-compatible coding agent.

> **Note:** The API key creation screen itself lives in the **Pystino**
> repository (`/console`), not in Cerea's SvelteKit chat app. This page
> documents the exact endpoints and troubleshooting steps from Cerea's
> reverse-proxy layout (`kit/caddy/Caddyfile` and `kit/caddy/modes/gateway.caddy`).

## Which endpoint URL to use

Always point coding agents at your deployment's **gateway origin**, never at
`/chat` or `/chat/`:

| Client type | Examples | Base URL |
| --- | --- | --- |
| **OpenAI-compatible** | Cline (VS Code), Continue, Cursor, Aider | `https://<your-cerea-host>/v1` |
| **Anthropic-compatible** | Claude Code | `https://<your-cerea-host>` *(without `/v1` — the client adds `/v1/messages`)* |

In Cerea's Caddy configuration:
- `/chat/*` routes to the Cerea web app (no `/v1/models` endpoint).
- `/` redirects (`302`) to `/chat/`.
- `/v1/*` routes directly to the Pystino gateway (`gateway:8000`).

## Setting up Cline in Visual Studio Code

1. Generate a personal API key in **`https://<your-cerea-host>/console`**.
2. Open Cline settings in VS Code:
   - **API Provider:** `OpenAI Compatible`
   - **Base URL:** `https://<your-cerea-host>/v1`
   - **API Key:** paste the gateway API key you just generated
   - **Model ID:** enter the exact model `id` returned by `GET /v1/models` (see verification below)

## Verify your endpoint and available models

Run this command from your terminal (replace `<HOST>` and `<KEY>`):

```sh
curl -sS -H "Authorization: Bearer <KEY>" https://<HOST>/v1/models
```

You should receive a JSON list of models with `"id"` fields. Use one of those
exact `"id"` strings in Cline.

## Troubleshooting: Cline says "no model found"

1. **Missing `/v1` in the Base URL**
   - `https://<host>` redirects to `/chat/` (HTML, not JSON).
   - **Fix:** set Base URL to `https://<host>/v1`.
2. **Pointed at `/chat` instead of the gateway**
   - `https://<host>/chat/v1` hits the chat app and returns 404.
   - **Fix:** remove `/chat` and use `https://<host>/v1`.
3. **Using a Cerea custom model ID or display name**
   - Custom models (`custom:<ObjectId>`) created in Cerea's **Resources › Models** exist only inside Cerea's database and are never exposed on `/v1/models`.
   - **Fix:** use the exact `"id"` returned by `GET https://<host>/v1/models`.
4. **Wrong credential type**
   - Browser sessions / OIDC tokens from Cerea do not work as Cline's API key.
   - **Fix:** use a gateway API key generated in `/console`.
5. **Internal / self-signed TLS certificate (`TLS_MODE=internal`)**
   - If your deployment uses Caddy's internal CA, VS Code/Node may reject the certificate silently or fail model listing.
   - **Fix:** trust the Caddy root CA in your OS/Node (`NODE_EXTRA_CA_CERTS`) or use a real TLS certificate.

## Note for the companion Pystino `/console` PR

Because the API key generation dialog lives in the **Pystino** repository, a
separate PR there should update the post-creation screen to display:
- The copyable **OpenAI-compatible Base URL** (`https://<host>/v1`)
- The copyable **Anthropic-compatible Base URL** (`https://<host>`)
- A quick **`curl .../v1/models`** snippet to verify available model IDs
- Setup hints for VS Code plugins (Cline / Continue) alongside the existing `opencode` command
