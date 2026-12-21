# The event bus (ADR 0160, step 1)

`src/lib/server/bus/`: doorbells between chat processes over Valkey pub/sub.
Read the ADR for the whole plan; this page is what step 1 built.

- **A doorbell says "look now" and carries nothing of record.** The message is
  the sender's id only. Mongo stays the record and the replay source;
  `Last-Event-ID` replay is unchanged. No change streams (MongoDB 4.4 works).
- **`getBus()`** connects when `CHAT_VALKEY_URL` is set (the kit sets it,
  database 1), and is in-process otherwise. `bus.publish(channel)` rings this
  process's subscribers and, with Valkey up, the others. Nothing throws into a
  caller; a connection that fails reconnects with backoff (100 ms doubling to
  5 s, jittered) and logs once per outage.
- **Channels** (`bus/channels.ts`): `abort` (the stop route), `turn:<conv>:<msg>`
  (the writer after an insert, and every turn-state change), `live` (a
  generation began or ended, any turn-state change; global, not per user yet).
- **Safety poll** (`POLL_MS`, code constants): aborts 500 ms down / 5 s up (the
  abort row is only visible for 90 s, so this is the one that must stay short),
  turn tail 250 ms / 2 s, live feed 2 s / 10 s. The interval is read each time
  a reader waits, and the bus calls every listener when Valkey goes up or down,
  so a reader drains once after a reconnect and drops to the short poll at once
  when the connection is lost.
- **`CHAT_REPLICAS` above 1 and no live Valkey** fails `/healthcheck` (503). One
  replica never fails on Valkey.
- **Specs:** `bus/fakeTransport.ts` is an in-memory Valkey (several transports on
  one hub behave like processes). `valkeyTransport.integration.spec.ts` runs
  against a real server (docker `valkey/valkey:8-alpine`, else a `valkey-server`
  or `redis-server` binary on PATH, else it says it did not run).
- **Not moved yet** (later steps of the ADR): the in-memory registries (machine
  links, terminal tickets, relay views, rate limits). The single-replica limit
  stays.
