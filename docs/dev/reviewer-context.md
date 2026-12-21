# The reviewer's context (ADR 0156)

What the decision model reads besides the action, and where each part comes from. The rule: the server
labels each part by its origin from its own records; text it cannot vouch for is left out or goes inside the
untrusted fence. Pure code in `src/lib/server/review/context.ts` (no I/O), rendered by `frame.ts`
(`inputText(fields, context)`), carried by `ToolReviewAsk.context` (`lib/types/ChatToolReview.ts`).

## The four parts

| Part                | Trusted        | Where it is built from                                                                                                                                                                                   | Budget                                                                                                                           |
| ------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1. The user's words | yes            | messages of the turn's branch with `origin` `typed` or `schedule`; the first and the most recent, newest last, with dates; older middle ones dropped with a line saying so                               | about 2,000 tokens                                                                                                               |
| 2. What the run did | no (fenced)    | up to 10 earlier calls (name, arguments, truncated), the agent's own line, prompts a model wrote, labelled by writer (a schedule's prompt that the chat assistant or an agent wrote, a delegating brief) | about 1,000 tokens, one cap for the whole part (`BUDGET.part2Chars`, 4,000 characters; model prompts take at most 1,200 of them) |
| 3. Source labels    | no (fenced)    | one label per call from its arguments ("fetched host/path", "read path", "result of connector X"); never the tool output                                                                                 | with part 2                                                                                                                      |
| 4. Outbound targets | yes (computed) | targets found in the reviewed call's arguments, checked against part 1's text, else the first earlier tool output that held them                                                                         | about 300 tokens                                                                                                                 |

Tool output text is used only for matching in part 4 and is never copied. What reaches the trusted part 4 is
the target itself (cut to a safe alphabet by the regular expressions), a call number and a tool name that is a
plain identifier. Token estimate everywhere: characters / 4.

Part 4 is heuristic: URLs, scp-style git remotes, e-mail addresses, bare host names with a common top-level
domain (`BARE_TLDS`; not `.sh` or `.zip`, which name scripts and archives far more often than hosts, though a URL with a scheme under them still counts), and IP
addresses. Each string is read twice, as written and with `'`, `"` and `\` removed, and the targets are united,
because the shell drops those characters before it connects: `curl 'https://good.com'@evil.net` and
`curl https://good.com\@evil.net` list evil.net (an `@host` right after a URL is a target too). A host is
normalised with `new URL()` (punycode, percent-decoding, IPv6); one it cannot parse is listed as an
"unparsed target" with its raw text cut to a safe alphabet. "none found" is only printed when no `scheme://` was
seen; a local-only or empty address says so. The lines read "in the user's messages" / "not in the user's
messages": the reviewer is the reader. Paths and command words are not checked, on purpose (they come from tool output in
ordinary work). A host matches only as a whole host: `example.com` is not found in `notexample.com`,
`sub.example.com` or `example.com.other.net` (`www.` is ignored). It can be avoided: a script the agent wrote
first, a computed host, an encoding, or a target the user did name; and it checks the target, not the payload.

## Who wrote a message: `origin`

`Message.origin` (`typed` | `schedule` | `wake`) is stamped by the conversation route when it writes a user
message, from the kind of request: a browser request is `typed` (a new message and an edit); a headless call
(`driveTurn`) says what it is through `locals.scheduledRun.turnKind`. The schedule executor passes `schedule`
only when `promptIsPersons(schedule)`; otherwise it passes `scheduledRun.promptWriter` (`chat` | `agent`,
`promptWriterOf`), and `runMcpFlow` gives that turn's prompt text to part 2 as `modelPrompts`, labelled with the
writer, never to part 1. Chat wakes (`code/chatWake.ts`) pass `wake`. A headless call without a
turn kind gets no origin. The request body is never read for it. Messages written before the field existed
have none and are left out of part 1.

## Callers

- **Main loop** (`textGeneration/mcp/runMcpFlow.ts`): `withRunContext` (`review/runHistory.ts`) wraps
  `chatToolReviewer` and adds the context to every ask that has none, from the branch's stored messages
  (`userMessagesOf` on `reviewMessages`, the messages before `preprocessMessages`, which puts clipboard pastes
  ahead of the typed text; a long message keeps its head and its tail) and the rounds finished so far
  (`recordRound`, called only when a reviewer is active; each stored result keeps its first and last 64 KB,
  also in `callsOfThread`). After a parked call is answered, the run's earlier rounds are not
  rebuilt: the history of the resumed run starts empty.
- **Sub-agents and background tasks** (`builtinTools/nestedAgent.ts`): `reviewContextForCall`. The user's words
  come from `deps.reviewUserMessages` (the parent turn's branch); the delegating prompt is part 2, labelled as a
  model's.
- **Not yet:** agent sessions on users' computers (`push/watch.ts`, `reviewPermissionAsk`) pass no context, and
  their request is byte for byte what main sent before ADR 0156: the context sentence is added to the default
  policy only when a context is passed (`predicateInstructions(policy, { withContext })`), and `frame.spec.ts`
  holds main's `decisionBody("m", "", SAMPLE_ASK)` as a golden literal. The chat's request without a context
  uses its default without the sentence, but with the chat's new contract text, which changed on purpose.
  Both defaults and the older stored ones are still read as "the default".

## Evaluation

Cases: `review/contextCases.json` (synthetic; today's standard cases get their goals from `standardGoals`).
Core: `review/contextEval.ts` (tested against a fake decision function). Script:
`npx vite-node scripts/eval_reviewer_context.ts -- --help` (see its header): both arms, thresholds 0.50 to
0.95, JSON and Markdown summary. Local, on demand, never in CI. The gate passes only with zero leaks, fewer
routine escalations and zero errored or refused answers in both arms (the gate line reports the counts);
`--repeat` and `--concurrency` must be whole numbers above zero.
