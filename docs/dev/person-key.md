# The person key: keying per-user data on the gateway person id

ADR 0161 (ai-stack), backlog C343. Read it before touching any of this. This page is what the
code does and what the upgrade needs; the reasons are in the ADR.

## State of the change

The migration and its window machinery are built and tested, and **switched off in code**:
`PERSON_KEY_MIGRATION_ENABLED` in `src/lib/server/identity/personKey.ts` is `false`. The rest of
the application still queries every owner field with an `ObjectId` (ADR 0161 step 1, the retype of
about 45 type declarations and every `new ObjectId(userId)`, is not done). Running the migration
before that would orphan every row, so with the constant false the runner entry returns at once,
the window never opens, merges are not paused, and `ownerKeysForUserId` answers the `ObjectId`
alone. **The change that retypes the application is the one that flips the constant.** Specs flip
it with `setPersonKeyMigrationEnabledForTests`.

## What it does

- **Key.** On a gateway preset (`isGatewayPreset()`), the gateway user id (`users.gatewayUserId`),
  a string. Without a gateway nothing is re-keyed: the progress record is written as done.
- **One migration** (`migrations/routines/rekeyPersonKey.ts`, registered last, `runEveryTime`)
  runs `runPersonKeyMigration` (`identity/rekeyPersonKey.ts`). It keeps its own progress record,
  the `personKeyMigration` collection, document `person-key-v1`: state `running` / `done` /
  `failed`, and per target (`<collection>:<field>`) the last finished row `_id` and counts. The
  runner never retries a migration with a `migrationResults` row, so this one decides for itself,
  from the record, whether anything is left. A failure throws, the runner logs it, the next start
  resumes after the last finished batch.
- **What it rewrites** is `identity/personKeyPlan.ts`: one entry per `USER_KEYED_COLLECTIONS`
  entry, with the field(s) and the collision rule. A registry entry with no plan entry fails
  `rekeyPersonKey.spec.ts`; so does a collection with a unique index on its owner field and no
  collision rule. **A new per-user collection needs an entry in both.**
- **Each rewrite is conditional on the old key** (`updateOne({_id, field: old}, {$set: new})`, in
  unordered `bulkWrite` batches), so a row already rewritten, by an earlier run or by a write in the
  window, matches nothing: idempotent without remembering what was done. No transactions (the
  kit's Mongo is standalone). MongoDB 4.4 only.
- **A duplicate key is a merge** (decision 3), only when the index that raised it holds the owner
  field. The old-key row is the stray, the new-key row the target: `keep-target` (the old row is
  dropped), `delete-stray` (same; a dropped schedule grant is revoked at the identity provider
  first), `rename` (skills, custom models: the old row is renamed `… (merged)` until unique, then
  re-keyed), `scheduleCounts` (upsert under the new `_id`, then delete the old; the count is reset
  to the number of schedules). **One departure:** a cloud environment that collides on
  `{userId, slot}` takes the next free slot instead of being deleted, because the registry's
  `delete-stray` would remove the environment that holds the person's work.
- **Users it cannot map** (a gateway preset and no `gatewayUserId` yet) are flagged
  `users.personKeyPending`, counted in `pendingUsers`, and re-keyed one at a time by `rekeyUser`
  at their next gateway login (`routes/login/callback/updateUser.ts`), under a per-user lock. Users
  with `mergedInto` are skipped.
- **The window** is "enabled, on a gateway, and the record is not `done`" (`personKeyWindowOpen`).
  In it, reads match both keys (`ownerKeys`), writes match both and set the new one
  (`windowedFilter`, `windowedSet`), `mergeStrays`, `foldPendingStrays` and the session check's
  background fold do nothing (`lastMergeSyncAt` stays unstamped so the first check after folds), and
  the machine hello (`code/machines.ts`) looks for its `codeDevices` row under either key, takes the
  new-key row when both exist, treats a revoked row under either key as revoked, and never inserts a
  second row.

## Upgrade note (for the release that flips the constant)

1. **Back up Mongo first.** `cerea-backup now` where the backup sidecar runs (`kit/tools/backup`),
   `mongodump` otherwise. Nothing in the migration checks that a backup exists. Rollback is
   restoring the backup and the previous image: the migration is forward only.
2. The first start with the new version runs the migration at boot while the chat serves. A hello
   that races the rewrite of its row retries, and after four attempts closes with 1013 ("try
   again"); galopin reconnects.
3. Duration: not measured yet. Measure per million rows on a copy of the owner's data before the
   live upgrade, and write it here.
4. After it: `db.personKeyMigration.findOne()` says `done` and `pendingUsers`;
   `db.users.countDocuments({personKeyPending: true})` is how many accounts still wait for their
   next login.
5. **No rolling upgrade: stop all replicas before the release that turns the migration on.** A
   replica of the previous version keeps writing `ObjectId` owners and knows nothing of the window,
   the flag or the sweep's pause, and a mixed fleet can create rows the re-key then misses.

## Not done yet (ADR 0161 steps 1 and 5, decision 2)

- A `fold-versions` collision deletes the old-key registry row without the share clean-up `mergeFileRegistry` does (`deleteAgentShares` for the folded row and the trimmed versions): links to the folded entry would point at a row that is gone. Reuse that clean-up before the constant is flipped.
- The retype to `PersonId` and the dual-key read/write paths in the application (only the machine
  hello is converted).
- `personAliases` and turning `mergeChatUsers` into alias writing.
- Removing the dual-key reads once `personKeyPending` is zero.
- Mid-merge strays (`mergedInto` with `mergeState: "moving"`) are skipped by the migration; a merge
  resumed after it would use `ObjectId`s against rows keyed by string.
- **The file registry and transfer collections (ADR 0152)** are in the plan and tested, but
  the application code around them is not retyped yet:
  - `contentFilename`, `findContentBlob` and the other `blobs/contentAddressed.ts` functions
    already accept a string person key as well as an `ObjectId` (`ContentOwner`), and the re-key
    writes the person key as a string into the file name, `metadata.cas.owner`, `casPending` and
    `casDeleting.owner`. The registry (`fileRegistry.ts`), `tickets.ts`, `download.ts` and the staging
    store still take `ObjectId` owners, and `sweepTransfer` builds `new ObjectId(cas.owner)`: that
    line throws on a person key and must become the owner string as it is when the registry is retyped.
  - `sweepTransfer` skips its blob phases while the re-key's window is open (it cannot match a blob
    to its entry while one has the new key and the other the old). A user re-keyed at their login
    after that has their blobs touched (all of them, before the move) and, while `personKeyPending`
    is still set (it is cleared only when every target is done), the sweep skips their blobs under
    either key, so a per-user run that stops partway cannot lose them.
  - An upload that finalises (`finalizeUpload`) while its owner's own per-user re-key runs can
    store its blob under the old key after the blob step has passed. Nothing is deleted, but the file
    stays invisible under the person key until a later run moves it.
  - Tickets and chunks of a mapped user are dropped by the re-key, not re-keyed. A ticket of a
    user not mapped yet stays until it expires, or until the per-user run at their login drops it.
