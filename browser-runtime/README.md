# cerea-browser: the retired browser runtime

**Retired (ADR 0144).** Playwright MCP is the browser now, and galopin no longer embeds or installs this
runtime. It stays in the repository only as the driver and the fixture pages of the desktop app's bridge
smoke tests (`desktop/scripts/smoke.mjs`, `smoke-playwright.mjs`, `screens.mjs`); porting them to Playwright
MCP and deleting this directory is a follow-up. Its contract files are frozen copies.

Tools (contract: `src/contract.ts`, a copy of Cerea's `src/lib/server/browser/contract.ts`):
`snapshot`, `diff`, `act`, `extract`, `screenshot`, `download`, `open` (a page of its own, no task), plus `end_task`.

```
npm ci
npx playwright-core install chromium
npm test                    # fixture pages on 127.0.0.1 only, a real Chromium
npm run lint                # prettier + tsc
node scripts/sync-contract.mjs   # re-copy contract, classifier, site rules from Cerea
node src/main.ts --profile /tmp/p --headless          # MCP over stdio
node src/main.ts --profile /tmp/p --http 8765 --token T --key-file KEY
```

Set `CEREA_TEST_NO_SANDBOX=1` for the tests where Chromium's sandbox is unavailable.

Layout: `session.ts` (browser, tabs, the six operations, approval gate), `tree.ts`
(aria JSON to the pruned snapshot, collapsing, size cap), `extract.ts`, `grants.ts`
(signed grants), `server.ts` (MCP), `args.ts` (lenient argument parsing), `sanitize.ts`.
Phase 2 (screencast, input) hooks in through `BrowserSession.withPage`.
