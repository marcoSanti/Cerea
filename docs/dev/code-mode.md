# Code mode

ADR 0141 (ai-stack), backlog C287. Code run by `execute_code` on the server sandbox can call the
conversation's tools through a `tools` module. User-facing description: `docs/sandboxes.md`. The
admin switch is `CHAT_CODE_MODE` (`src/lib/server/codeMode.ts`).

## Where things are

- Sandbox side: `sandbox/exec-image/cerea_tools.py` (the `tools` module), `bridge.py` (wait helper),
  `execd.py` (run clock that stops while calls wait), `run.py`.
- Chat side: `codeExecution/toolBridge.ts` (`serveBridge`, `withRunBudget`), `nestedApproval.ts`,
  `serverBackend.runWithTools`, `sandboxSessions.run({ bridge })`.
- One dispatch path: `executeToolCalls` in `textGeneration/mcp/toolInvocation.ts` builds the
  `NestedTools` given to `execute_code` (`ctx.nestedTools`). A nested call is a normal call with
  `parentUuid` set, so the resolver, enabled set, blocker, approval gate and audit are the turn's own.
- Display: `components/chat/NestedToolCalls.svelte` folds nested calls under the run; failed,
  declined and pending ones stay visible. `utils/nestedToolCalls.ts` removes nested frames from
  what is replayed to the model.

## Rules to keep

- The chat owns the run id; the sandbox's `active` file is never used for attribution.
- A run that uses `tools` is served live in the turn (no park). Everything else parks as before.
- Nested calls never park the turn: an "ask" tool waits on its card inside the run (`codeRun` rows
  are skipped by the approval sweeper and by resume backfill).
- Excluded from nesting: `NESTED_EXCLUDED_TOOLS` in `codeExecution/nestedPolicy.ts`.

## Evaluation

`scripts/code-mode-eval.ts` runs five cases (three where code mode should win, two single calls)
against a fake tracker connector, with `execute_code` offered or not, and reports steps, tokens,
time, correctness and whether code mode was chosen. Local, on demand, never in CI:

    OPENAI_BASE_URL=... OPENAI_API_KEY=... MODEL=... REPEAT=5 node scripts/code-mode-eval.ts

It measures the model's side only; code runs in a local Python process, not the sandbox. The
bridge's real latency is a separate measurement on a deployed stack.
