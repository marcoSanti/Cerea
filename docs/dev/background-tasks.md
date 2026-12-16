# Background tasks: chat sub-agents that outlive the turn

ADR 0143 (ai-stack). A background task is the `delegate` sub-agent's loop
(`textGeneration/builtinTools/nestedAgent.ts`) run off the request, with a
durable record. Files:

- `src/lib/types/BackgroundTask.ts`: the record. One row in `backgroundTasks`
  per task: conversation, `originMessageId` (the branch the result goes to),
  title, brief, model, tool allowlist, per-run budgets, state, result, `thread`
  (the sub-agent's messages without its system message), `runs`, and the live
  run's `runId` and heartbeat. Owner-keyed (`identity/userKeyedCollections.ts`),
  deleted with the conversation (`conversationStorage.ts`), in the data export.
- `server/backgroundTasks/store.ts`: owner-scoped reads and writes. Only the
  run holding `runId` may write the outcome; a cancelled, swept or deleted task
  cannot be brought back by a run that lost it. The per-user running cap
  (`BACKGROUND_TASKS_MAX_PER_USER`, default 3, `limits.ts`) is settled after the
  insert, like schedules.
- `server/backgroundTasks/runner.ts`: `startRun` runs `runNestedAgent` detached
  from the turn, saves the thread after each round (`onThread`), beats a
  heartbeat, takes messages queued for it (`pullMessages`), and on its end writes
  the outcome and calls `onBackgroundTaskEnded`. A run asks the background grant
  for a fresh token first (the turn's may expire). `BackgroundTaskRunner` (in
  `hooks/init.ts`) marks every running task interrupted at start-up and sweeps
  those whose heartbeat stopped (another instance died).
- `builtinTools/backgroundTaskTools.ts`: `task_start`, `task_read`, `tasks`,
  `task_send`, `task_cancel`. They are bound to the turn's request plumbing like `delegate`
  (`NestedAgentBuiltinTool`): the run keeps using that turn's model client and tool
  list after the turn ends. Offered where `delegate` is, and in woken and
  scheduled turns too.
- `code/chatWake.ts`: the wake queue carries `tasks` next to `sessions`. The
  wake turn's header names each task and never its text (the model reads it with
  `task_read`, untrusted) and tells the model to present it in the conversation's
  current context. The turn continues the branch holding the task's origin
  (`wakeParent`). Same cap (20 per chat per hour) and same background-grant check.

**Approvals.** A sub-agent cannot park on a card the way the chat's loop does.
A tool that needs the user's approval is refused inside the run
(`createSubAgentApprovalGuard`); a run that was refused something ends
`needs_user` with the tools named in `blocked`. The woken chat can ask for them
on its own card, and `task_send` continues the task once they are approved.

**Test knobs** (e2e only): `BACKGROUND_TASKS_SWEEP_MS`, `BACKGROUND_TASKS_STALE_MS`.

**`task_send` and resume.** A running task takes the message at its next round
(`pending`, `takePending`); a message that arrives as the run ends starts the
next run itself. Any other state is claimed atomically (`claimResume`): the
thread keeps its messages, `runs` goes up, the last outcome is cleared, the
per-user cap is settled after the claim (past it the task goes back as it was).
The stored tool allowlist is intersected with what the resuming turn offers. A
large thread is compacted first (`compact.ts`: older tool results cut short,
then the oldest rounds replaced by one note, never splitting a call from its
result).
