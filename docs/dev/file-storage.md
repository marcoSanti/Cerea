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
