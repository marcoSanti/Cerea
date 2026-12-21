# File storage: the blob-store seam

Every stored file (attachments and their extracted text, `execute_code`
deliverables, knowledge uploads, project documents, Office previews) goes
through `BlobStore` (`src/lib/server/blobs/`, reached as
`collections.blobStore`). **Never open a `GridFSBucket`, touch `files.files` /
`files.chunks` / `codeOutputs.*`, or build an S3 client outside that
directory**: `blobs/seam.spec.ts` fails the build if you do (only
`scripts/blobs-migrate.mjs` and the e2e seeders under `tests/` are exempt).

- Two buckets: `files` and `codeOutputs`. Ids are `ObjectId`s (the
  `gridFsId` field of `codeExecutionOutputs` keeps its old name and names a blob).
- Backends: `GridFsBlobStore` (default; its index rows are GridFS's own
  `<bucket>.files` documents, so existing data needs no migration) and
  `S3BlobStore` (`CHAT_BLOB_STORE=s3`; bytes at `<prefix><bucket>/<id>`, one row
  per blob in the `blobs` collection with the same field names as GridFS rows:
  `filename`, `length`, `uploadDate`, `metadata`).
- **Queries are Mongo filters over those rows** (`find`, `findOne`, `iterate`,
  `count`, `distinct`, `update`), never the backend's own metadata search, so a
  filter means the same on both. Put what you will query under `metadata.*`.
- Write order on S3: object first, then the row. Delete: object first, then
  the row, so a failed delete leaves the row for a retry or a sweep.
  `deleteMany` counts a blob already gone as deleted; `delete` of a missing one
  throws `BlobNotFoundError`.
- Settings are env-only (`CHAT_BLOB_STORE`, `CHAT_S3_*`; parsed and validated in
  `blobs/config.ts`) and the boot self-check (`selfCheck`, called from
  `Database.initDatabase`) refuses to start on a bad one.
- Specs: use `blobs/testing.ts` (`putBlob`, `findBlobs`, `countBlobs`,
  `removeBlobs`, `setUploadDate`) instead of reaching into collections. The
  contract suite runs on both backends (`TEST_S3_ENDPOINT` enables the S3
  half); run any server spec on S3 with `CHAT_BLOB_STORE=s3` and `CHAT_S3_*`
  (the server setup passes them through). CI does both against RustFS.
- S3 objects with no index row (a crash between the PUT and the row insert) are
  swept daily by `sweepOrphanObjects`, called from `sweepOrphanAttachments`
  (older than an hour, prefix listing: the credentials need `s3:ListBucket`).
  `deleteMany` falls back to per-object deletes if the store rejects
  `DeleteObjects`. Not built: pre-signed direct downloads (files are streamed
  through the app).
- The migration tool never copies while `CHAT_BLOB_STORE=s3` (a file deleted
  since the switch would come back): see the procedure in `docs/storage.md`.
- `docs/storage.md` is the operator page, including the migration procedure.

## Content-addressed blobs, the file registry and the transfer endpoint (ADR 0152, step 1)

New code that keeps a file for a user and moves it to or from an agent machine uses these three
parts, not a new chunk protocol. Nothing existing was moved onto them yet (later steps).

- **Blobs by sha256** (`blobs/contentAddressed.ts`): `putContentBlob(store, owner, stream)` hashes
  while it streams (Cerea never trusts a client's digest; `expectSha256` is only a check) and names
  the blob `<owner>-<sha256>` in the `files` bucket, with `metadata.cas = {owner, sha256}`. A unique
  partial index (`blobs/casIndex.ts`: bucket, `metadata.cas.owner`, `metadata.cas.sha256`) makes
  two uploads of the same bytes converge: the loser's duplicate-key error deletes its copy and
  returns the winner's blob. Dedup is per owner, never across users. A row still being written has
  no `metadata.cas` (it carries `metadata.pending`), so it is outside the index and is swept after
  an hour. Not `metadata.owner`: `bucket:knowledgeBlobs` already merges and erases by that field.
- **The registry** (`transfer/fileRegistry.ts`, collection `fileRegistry`, type `RegisteredFile`):
  one row per owner, scope (`agentSession` + `deviceId` + `sessionId`) and path, with `provenance`
  and `versions[]` of `{sha256, size, mime, author, turn?, at, revision?}` (oldest first, at most
  20). Versions name blobs by owner and digest. `registerVersion` (same digest as the latest is not
  a new version), `deleteFile`, `deleteVersions` (release blobs nobody names), `listScopeFiles`,
  `findFile`. Registered in `userKeyedCollections.ts` with `transferTickets` and `transferChunks`.
  `sweepTransfer` (called from the knowledge orphan sweep) is the mark-and-sweep: blobs no
  registry row names (after a grace hour), stale pending rows, expired tickets and their chunks.
- **Tickets and the endpoint** (`transfer/tickets.ts`, `stagingStore.ts`, `tusServer.ts`,
  `download.ts`, routes `api/v2/transfer/files/[[id]]` and `api/v2/transfer/blob`): mint with
  `mintUploadTicket` / `mintDownloadTicket` (server side only; no HTTP minting yet), pass the
  secret to the machine, and read the outcome from Cerea's own record (`copyFromMachine` and
  `copyToMachine` in `transfer/agentFiles.ts` do the whole round trip over `MachineLink.filesPush`
  and `filesPull`). The routes are answered before the login wall (`transfer/hook.ts`): the
  `X-Transfer-Ticket` header is the only credential. Wire details: `agent/PROTOCOL.md` §9.7.
  Uploads are tus (`@tus/server`, MIT) over a staging store: chunks in `transferChunks`, state on the
  ticket row, copied into the blob store when the last byte arrives. Replicas can share it; the
  stored offset is the guard, tus's lock is in-process.

### Rules added after review, and what agent artifacts build on

- **A dedupe races a release or sweep.** A dedupe sets `metadata.cas.touchedAt` on the blob it
  kept. Release (`releaseDigests`) and the sweep skip a blob touched within the grace hour, and
  delete conditionally (`deleteContentBlobIfIdle`: one atomic update that takes the blob out of the
  owner+digest index if it is not touched since the cutoff, then the delete). A dedupe that finds
  the blob claimed stores its own bytes. A claim whose delete never ran (`metadata.casDeleting`) is
  swept after the grace hour.
- **Merge** moves blobs first, then rows, so a row never names a digest its owner lacks.
- **Resume.** A used-up download ticket still serves `Range` requests that start past zero until it
  expires (still bound to its machine); a whole read is refused. The HEAD of a finished upload
  answers 200 with `Upload-Offset` = size; a second creation for the ticket answers 409 with the
  upload's `Location`. galopin does not follow redirects, refuses a `Location` outside Cerea's
  origin, and bounds the 409 → HEAD → continue loop by its retry count.
- **Type of a file.** The `filetype` tus metadata is ignored. `mime` on a version is derived by
  Cerea from the path's extension (an allowlist) and, for images and PDF, the first bytes
  (`transfer/mime.ts`); anything else is `application/octet-stream`. **The registry's `mime` is not
  trusted for rendering:** it is a label. Whatever shows a registered file sandboxes it itself.
- **Endpoint headers.** Downloads carry `Content-Disposition: attachment` and
  `Content-Security-Policy: sandbox`; the tus server's CORS allows only `PUBLIC_ORIGIN`'s origin,
  never `*`. A device's tickets are deleted when it is unpaired, removed or revoked
  (`revokeDeviceTickets`, called with the file cleanup from `onDeviceRemoved`). `StagingStore.write`
  needs `upload.status` `"open"`.
- **Copies are gated.** `copyToMachine` needs `codeFileWriteEnabled()` and the machine's
  `fileTransfer` capability before a ticket is minted; `copyFromMachine` needs the capability.

For agent artifacts (the registry API a caller may rely on):

- `FileVersion.files?: {relPath, sha256, size}[]`: a manifest (a page: at most 64 files, 16 MiB in
  all with the main file, plain relative paths; `validateManifest`, enforced by `registerVersion`).
  Manifest digests count as references everywhere a version's `sha256` does (release, sweep, merge,
  the `versions.files.sha256` index). Two versions with the same main file and different manifests
  are different versions.
- `FileVersion.revision` / `shownRevision` / `callId`: per-version provenance (the machine's
  revision when read, the revision the agent showed, the `show_user` call).
- `scopeUsage(userId, scope)` → `{copies, bytes}`; `reserveScopeUsage(userId, scope, want, limits)`
  (one conditional update, so concurrent copies cannot both pass a cap) and `releaseScopeUsage` when
  the copy fails. A cumulative counter (collection `fileScopeUsage`): deleting a copy does not hand
  the budget back. The caller's policy (200 copies / 250 MiB per session) is the `limits` it passes.
- `deleteScope(userId, scope)` and `deleteDeviceScopes(userId, deviceId)` (index
  `{userId, "scope.deviceId"}`): rows, blobs and counters. Machine unpair / removal / revoke call
  `onDeviceRemoved` (`transfer/deviceRemoval.ts`).
- `copyToMachine` registers nothing. A caller that wants a user version after it registers one with
  `registerVersion` (author `"user"`) and `answer.entry.revision` as the version's `revision`.

## Agent artifacts (ADR 0150 item 3), the first user

`transfer/agentArtifacts.ts` is the policy over the engine; the routes are under
`src/routes/api/v2/code/artifacts/`. Rules a change must keep:

- **When.** `copyShownFile` runs when the user first opens a shown file's card or panel (the
  browser's `PresentedFilesStore.openCopy`), never at show time. It is the user's own session that
  asks; no ticket is minted to a browser. `files.push` is still the only way bytes arrive.
- **What and how big.** `utils/agentCopy.ts` (shared with the browser): binary classes from the
  path (Office and PDF 30 MiB, images 8 MiB), text kinds 2 MiB by the shown kind; anything else is
  not copied. The cap is the ticket's `maxBytes`, so the machine refuses a larger file before a
  byte is sent (`too_large`). Per session 200 copies and 250 MiB (`reserveScopeUsage` before the
  push, handed back down to what was stored, and wholly on a failure or an identical-bytes show).
- **A page** is its source plus the files the page loaded, as the version's `files` manifest: the
  browser lists the paths its bundler read (`pageBundle`'s discovery), the server drops what is not
  a plain relative path inside the page's folder or is a secret path (`isSecretPath`), and pushes
  each (`pushFromMachine`: blobs, no registry row) before registering the page once. The inlined
  document is never stored; the preview is bundled from the copy when opened.
- **One version per turn.** `registerVersion({replaceSameTurn})` replaces the latest version when
  it has the same `turn` and author. `turn` is the machine's id of the assistant message.
- **Serving.** `GET /api/v2/code/artifacts/[id]/[sha256]` (`?file=` for a manifest file) is
  owner-only, always `attachment`, CSP `sandbox`, `nosniff`, typed `application/octet-stream`: the
  registry's `mime` is a label, never a licence to render. Previews fetch the bytes and render in
  the chat's own sandboxed views.
- **Deleting.** The session deleted through Cerea (`DELETE v1/agents/:id`) calls `deleteScope`; a
  removed, unpaired or revoked machine calls `onDeviceRemoved`; erasure is
  `userKeyedCollections`. The sweep (`agentSessionSweep.ts`, part of the daily orphan sweep) marks a
  session missing from an online machine's complete `session.list` (`missingSince` on the scope's
  usage row, cleared when it is listed again), and after 7 days asks `session.get`: only
  `not_found` deletes, so an archived session, or one a cut listing left out, is kept. An offline
  machine or a failed listing changes nothing.
