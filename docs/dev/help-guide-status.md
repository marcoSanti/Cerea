# Cerea Embedded Help Guide — Status & Handoff

## Goal

Add an embedded, interactive, macOS Spotlight-style Help Guide to Cerea that:
1. **Extracts documentation** from the application source code and user-facing `docs/*.md` into an embedded knowledge base (`src/lib/server/help/helpKb.json`) via a repeatable script (`scripts/build-help-kb.mjs`).
2. **Provides an LLM-interrogable knowledge base** using Cerea's available models:
   - Server-side weighted BM25 lexical search engine (`src/lib/server/help/search.ts`) with zero external DB requirement.
   - REST API: `GET /api/v2/help` (instant Spotlight search & browse) and `POST /api/v2/help/ask` (streaming RAG answer grounded in retrieved KB passages using Cerea's available model, with graceful fallback if no model is available).
   - Built-in LLM tool `search_help` (`src/lib/server/textGeneration/builtinTools/helpSearchTool.ts`) so models can interrogate the help KB inside normal chat conversations.
3. **Interactive macOS Spotlight-style UI** (`src/lib/components/help/HelpSpotlight.svelte`):
   - Floating centered Spotlight modal with instant as-you-type search, category grouping, keyboard navigation (`↑`/`↓`, `Enter`, `Esc`, `Tab` to Ask AI).
   - Split preview pane with formatted markdown content (sanitized with DOMPurify) and clickable "Go to page" route links.
   - Streaming "Ask AI" mode powered by Cerea's available models (with model picker when multiple models are available, citations, follow-up questions, graceful fallback).
   - Suggested questions and quick topics when the query is empty.
4. **Three triggers**:
   - Keyboard shortcut: `⌘/` / `Ctrl+/` (and `F1`).
   - Button in the bottom sidebar menu (`src/lib/components/NavMenu.svelte`).
   - Interaction with the chat itself: `/help` (and `/help <question>`) in `src/lib/components/chat/ChatInput.svelte` opens the Help Spotlight directly, plus the `search_help` built-in tool for asking Cerea questions in chat.

## Branch

- Branch: `feat/help-guide` (created from `main`)

## Completed Files

- `scripts/build-help-kb.mjs` — extracts 64 docs across the full Cerea repo (user guides, `agent/README.md`, `agent/PROTOCOL.md`, `kit/README.md`, `MAINTAINING.md`, `docs/dev/*.md`) + live source metadata (routes, keyboard shortcuts, slash commands, built-in tools, galopin CLI subcommands, `kit/.env.example` variable names) into `src/lib/server/help/helpKb.json`.
- `src/lib/server/help/helpKb.json` — **1,848 structured entries from 64 docs across 12 components** (`admin`, `browser`, `chat`, `connectors`, `desktop`, `dev`, `galopin`, `kit`, `knowledge`, `office`, `pystino`, `sandbox`), 2.4 MB server-only.
- `scripts/embed-help-kb.mjs` — optional embedding script for any OpenAI-compatible or Pystino `/v1/embeddings` endpoint (generates `src/lib/server/help/helpKb.vectors.json`).
- `scripts/query-help-kb.mjs` — CLI tool to inspect and query the embedded KB directly from the terminal (`--stats`, `--component`, `--limit`).
- `src/lib/server/help/embeddings.ts` — optional hybrid vector + BM25 RRF fusion (`fuseRanked` from `src/lib/server/knowledge/hybrid.ts`).
- `src/lib/server/help/types.ts` — shared TypeScript interfaces (now with `component` and `audience`).
- `src/lib/server/help/search.ts` — weighted BM25 lexical search engine + `searchHelpKbHybrid()`, component/category filtering, audience weighting, EN/IT stopwords, starter topics, snippet extraction, and LLM context formatter.
- `src/lib/server/help/ask.ts` — RAG prompt builder and streaming model caller using `generateFromDefaultEndpoint` + `models` / `taskModel`, with graceful fallback when no model is available.
- `src/routes/api/v2/help/+server.ts` — `GET /api/v2/help?q=&category=&limit=` instant search endpoint.
- `src/routes/api/v2/help/ask/+server.ts` — `POST /api/v2/help/ask` NDJSON streaming AI answer endpoint.
- `src/lib/server/textGeneration/builtinTools/helpSearchTool.ts` — `search_help` built-in tool registered in `src/lib/server/textGeneration/builtinTools/index.ts`.
- `src/lib/stores/helpSpotlight.svelte.ts` — shared Svelte 5 state store for all three triggers.
- `src/lib/components/help/HelpSpotlight.svelte` — macOS Spotlight-style interactive UI with live preview pane and streaming Ask AI mode.
- `src/routes/+layout.svelte` — mounts `<HelpSpotlight />` globally alongside `<CommandPalette />`.
- `src/lib/components/NavMenu.svelte` — adds Help button in the bottom menu (`⌘/` hint).
- `src/lib/components/chat/ChatInput.svelte` — intercepts `/help` and `/help <question>` to open the Help Spotlight directly.
- `messages/en.json`, `messages/it.json`, `messages/en-XA.json` — EN/IT translations + regenerated pseudo-locale.
- `scripts/i18n-check.mjs` — registered `src/lib/components/help` in `CONVERTED` and added `"Esc"` to `SAME_AS_ENGLISH`.
- `src/lib/server/help/search.spec.ts` and `src/lib/server/textGeneration/builtinTools/helpSearchTool.spec.ts` — unit tests.

## Cline / API Key Endpoint Investigation (2026-12-28)

- Added `docs/coding-agents-setup.md` (indexed into `helpKb.json` under component `pystino`, audience `user`) documenting exact Base URLs (`https://<host>/v1` for OpenAI-compatible clients like Cline vs `https://<host>` for Anthropic-compatible clients like Claude Code), `curl /v1/models` verification, and the 5 causes of "no model found" in Cline.
- **Important repo boundary:** The API key generation UI that shows the newly generated key and `opencode` install command lives in the **separate `Pystino` repository** (`/console`), NOT in Cerea (`paoloviviani/Cerea` only links to `/console` from `NavFooter.svelte` and `ModelsManager.svelte`). A companion PR in the **Pystino** repo is required to update that screen.

## Verification Status

- **Passed**:
  - `node scripts/build-help-kb.mjs` — generated **1,848 entries from 64 docs + source metadata across 12 components** (2.4 MB server-only).
  - `node scripts/query-help-kb.mjs` — verified live retrieval for `galopin`, `pystino`, and `kit` queries.
  - `npm run i18n:pseudo` — regenerated `messages/en-XA.json` (4095 messages).
  - `node scripts/i18n-check.mjs` — **passed** (4095 messages, 4095 used, 277 converted templates).
- **Not run** (`node_modules/` is not installed in this checkout and the sandbox has no network access to fetch npm packages):
  - `npx vitest run src/lib/server/help/search.spec.ts src/lib/server/textGeneration/builtinTools/helpSearchTool.spec.ts`
  - `npm run check` (TypeScript + `svelte-check`)
  - `npm run lint` (Prettier + ESLint)
  - Playwright client/e2e tests for `HelpSpotlight.svelte`
  - `node scripts/embed-help-kb.mjs` (needs a reachable Pystino / OpenAI-compatible `/v1/embeddings` endpoint and model name)

## Next Steps (for continuation)

1. Run `npm install` (with network access), then execute:
   - `npx vitest run src/lib/server/help/search.spec.ts src/lib/server/textGeneration/builtinTools/helpSearchTool.spec.ts src/lib/server/textGeneration/builtinTools/builtinTools.spec.ts`
   - `npm run check`
   - `npm run lint` (fix any Prettier/ESLint formatting on the new files if needed)
2. **Optional enhancement — Pystino embedding model hybrid retrieval**:
   - The user noted their Cerea installation with opencode provides Pystino embedding models.
   - Add an optional `scripts/embed-help-kb.mjs` that embeds `helpKb.json` entries via `src/lib/server/knowledge/embed.ts` (or OpenAI-compatible `/embeddings` against the configured Pystino endpoint) into `src/lib/server/help/helpKb.vectors.json`.
   - Fuse cosine similarity with BM25 scores in `src/lib/server/help/search.ts` using `fuseRanked()` from `src/lib/server/knowledge/hybrid.ts`.
3. Add a client/e2e test verifying keyboard shortcut (`⌘/`/`Ctrl+/`/`F1`), bottom menu button, and `/help` chat command.
4. Commit the branch changes (`feat/help-guide`) once checks pass.
