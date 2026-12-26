# TraceLens Implementation Log

Concise, factual record of milestones, decisions, schema changes, and test runs.

## Milestones

- **M0 — Scaffold and stack (commit `a643218`)**: Next.js 16 App Router + React 19 + TypeScript + Tailwind v4 scaffold.
- **M1 — Stack, infrastructure, schema (commit `3d07bb4`)**: PostgreSQL 18 + Redis 8 via Docker Compose; Drizzle config/client; initial schema for investigations, log events, error groups, investigation runs; initial migration `20261224110204_true_betty_brant`.
- **M2 — Ingestion, parser, tests (commit `2efaec6`)**: JSONL parser/normalizer, streaming upload storage, BullMQ queue/worker, ingestion processor, reconciliation, workspace isolation, investigation CRUD routes, dashboard/detail UI, test suites. Migrations `20261225054849_nervous_thunderbird` (workspaces + investigation metadata) and `20261225091301_upload_generations` (upload generations, active snapshot swap) are present in the tree; working tree was clean at this pass.
- **M3 — Context documentation (2026-12-26)**: appended project context to `AGENTS.md` and created `docs/PROJECT_STATE.md`, `docs/IMPLEMENTATION_LOG.md`. No application code, schema, or migrations changed.
- **M4 — Day 3 deterministic log analysis (2026-12-26)**: added deterministic error fingerprinting (`lib/error-fingerprint.ts`, stored in `log_events.fingerprint` during `insertUploadLogEvents`), pure time-bucket/spike/timeline engine (`lib/log-analysis.ts`), SQL-aggregated active-upload analysis queries + workspace-scoped orchestrator (`db/analysis.ts`), `GET /api/investigations/:id/analysis`, tests (`tests/error-fingerprint.test.ts`, `tests/log-analysis.test.ts`, `tests/analysis-db.test.ts`), and detail-page analysis UI (`components/investigation-analysis.tsx` mounted from `components/investigation-detail.tsx`). No schema/migration changes; Day 4 not started.

## Architectural decisions

- **Anonymous workspace isolation**: workspace id comes only from HTTP-only cookie `trace_lens_workspace`; list/create ensure the workspace, all other routes require an existing workspace and return `404` for mismatches. Never accept workspace id from body/query.
- **Upload generations**: every upload is a durable `investigation_uploads` row; `log_events` reference `upload_id`. Staging events are isolated per upload; completion atomically promotes the new generation and deletes superseded/superseded rows; failure touches only the failed attempt, preserving the active snapshot.
- **Database-enforced invariants**: partial unique index for one non-terminal upload per investigation, partial unique index for one active upload, check constraint that active implies completed. Claim/completion/failure use transactions with row locks on the investigation.
- **Idempotent ingestion**: deterministic BullMQ job id `ingest-${uploadId}`, retries clear and re-insert only that upload's events, status transitions are conditional on upload still being non-terminal, stale/terminal jobs are no-ops.
- **Self-healing**: worker reconciliation re-enqueues missing jobs for `PENDING` rows and finalizes orphaned/terminal-job rows; enqueue failures in upload route are logged and left to reconciliation rather than rolling back durable upload.
- **Safe failure reporting**: unrecoverable errors use safe user-facing messages; terminal DB failure is persisted before temp file cleanup; temp files are never referenced by user-supplied paths.
- **Streaming and batching**: uploads streamed via Busboy to disk; JSONL parsed via readline stream and inserted in configurable batches; no whole-file buffering in worker path.
- **Two processes**: Next.js web server and separate Bun BullMQ worker (`bun run worker`); shared PostgreSQL/Redis only.
- **Day 3 deterministic analysis**: fingerprint only `ERROR`/`FATAL` events at insert time using SHA-256 over level + normalized message + normalized stack (first 8 stack lines, max 1000 chars). Normalization replaces UUIDs, timestamps/dates, emails, URLs, IPv4, long hex, prefixed IDs, and numbers/units with placeholders; missing/empty messages become `<empty>`.
- **Day 3 derived grouping over active snapshot**: error groups are computed on demand from `log_events` for the active upload using SQL aggregation (`GROUP BY fingerprint, level`) instead of maintaining `error_groups` rollups during ingestion; this keeps replacement/failure semantics consistent and avoids ingestion pipeline churn.
- **Day 3 aggregation and bounds**: time distribution is computed with SQL bucket counts and gap-filled in JS; bucket widths scale with range (60s/5m/15m/1h/6h/1d/7d/30d) and cap at 500 buckets. Analysis uses 3 SQL queries over the active upload only (range/counts, groups, buckets; groups + buckets in parallel) and never loads all events into app memory.
- **Day 3 spike heuristic**: compare each bucket with up to 6 preceding baseline buckets (minimum 3); spike iff count ≥ max(5, baselineMean + 3 × baselineStdDev) and count ≥ 2 × baselineMean (or ≥5 when mean is 0). Separate volume and error series. Configurable via function overrides, no UI/env configuration.
- **Day 3 timeline**: chronological merge of detected error/volume spikes and up to 5 recurring error groups (count ≥ 2), deterministic tie-breaking; capped at 100 events.

## Schema changes and migrations

1. `drizzle/20261224110204_true_betty_brant` — initial schema: `investigation_status`, `log_level`, `run_status` enums; `investigations` (status/filename/totals/error), `log_events` (investigation_id), `error_groups`, `investigation_runs`.
2. `drizzle/20261225054849_nervous_thunderbird` — added `workspaces`; added `investigations.workspace_id` (NOT NULL) FK to workspaces, `malformed_lines`, `error_message`; made `investigations.filename` nullable; added workspace index.
3. `drizzle/20261225091301_upload_generations` — added `upload_status` enum and `investigation_uploads` (active flag, storage key, timestamps, partial unique indexes, check constraint); backfilled generations from existing investigations and linked existing events via `log_events.upload_id`; dropped `investigation_id` from `log_events` and status/filename/totals/error columns from `investigations`; dropped `investigation_status` enum; added `(upload_id, timestamp)` index.

No schema changes in M3.

No schema changes in M4 (Day 3) — the existing `log_events.fingerprint` column and index were used; no migration was generated. `error_groups` and `investigation_runs` remain unused.

## Tests performed

- Existing automated suite (40 tests across 7 files, not executed in this docs-only pass; requires Postgres/Redis for DB-backed files):
  - `tests/log-parser.test.ts` (11): full event parsing, optionals, timestamp formats, invalid timestamp rejection, level normalization, malformed inputs, JSONL content/file batching and empty/malformed rejection.
  - `tests/storage.test.ts` (8): valid streaming upload, filename sanitization, extension/MIME/empty/no-file/size/multipart rejection.
  - `tests/ingestion.test.ts` (8): successful parse+batch insert+complete, stale/missing upload and file failures, no-valid-events failure, completion race failure, retryable propagation and safe message, finalization failure propagation, stable unique job ids.
  - `tests/ingestion-reconcile.test.ts` (2): re-enqueue missing `PENDING` job; finalize upload after terminal BullMQ job and clean file.
  - `tests/upload-generations.test.ts` (4): concurrent claim winner/conflict, partial unique index guard, atomic replacement swap, failed replacement preservation + stale no-op.
  - `tests/workspace-isolation.test.ts` (7): owner read/list/rename/delete, cross-workspace denial for read/claim/rename/delete, strict-body `workspaceId` rejection.
- **2026-12-26 (M3)**: `bun run typecheck` → passed (`tsc --noEmit`, no errors). No application tests were run because no runtime code changed.
- **2026-12-26 (M4 / Day 3)**:
  - `tests/error-fingerprint.test.ts` (6): equivalent messages with numeric/timestamp/UUID/email/URL/IP/hex/prefixed-ID variables share a fingerprint; distinct messages/levels differ; stack normalization; missing/empty multiline messages; inline stack parity.
  - `tests/log-analysis.test.ts` (14): parser rejects missing/invalid timestamps; bucket size selection/alignment/fill/empty-invalid ranges; spike detection normal fluctuations, abnormal burst, baseline requirements, zero baseline, high steady baseline, configurable thresholds, error vs volume spikes; timeline ordering/filtering/empty state.
  - `tests/analysis-db.test.ts` (5, local Postgres): empty investigation; equivalent-error grouping + severity separation + representative message/first-last timestamps; 1000-event high-volume recurring error and bucket sums; time distribution + error/volume spike detection + timeline end-to-end; workspace/investigation isolation and active-upload-only staging exclusion.
  - `bun test` → **65 pass, 0 fail** (310 expect calls, 9 files; all DB-backed suites ran against local Postgres).
  - `bun run typecheck` → passed; `bun run lint` → passed after fixing effect setState lint and unused import; `bun run build` → passed (Next.js 16.5.3, new `/api/investigations/[id]/analysis` dynamic route present).

## Handoff — 2026-12-26 context documentation

- **What changed**: Created persistent project context documents; no feature code touched.
- **Files modified/created**: `AGENTS.md` (project context appended after CLI-managed blocks), `docs/PROJECT_STATE.md` (new), `docs/IMPLEMENTATION_LOG.md` (new).
- **Schema/API changes**: none.
- **Tests executed**: `bun run typecheck` — passed. `bun test` not executed in this pass.
- **Remaining work**: all Day 3/Day 4 features (log event exploration/grouping/runs) and minor UI gaps (rename control, dynamic max-size copy).
- **Known issues**: see `docs/PROJECT_STATE.md` — stale temp file possible when deleting an investigation during processing; hardcoded 10 MB UI copy; unused `error_groups`, `investigation_runs`, `log_events.fingerprint`.
- **Next recommended task**: confirm Day 3 scope before implementation; likely start with a workspace-scoped read-only log events API/UI using active upload only.

## Handoff — 2026-12-26 Day 3 deterministic log analysis

- **What changed**: implemented fingerprinting, recurring error grouping, time distribution buckets, spike detection, incident timeline, analysis API, and detail-page UI. Day 4 not started.
- **Files created**: `lib/error-fingerprint.ts`, `lib/log-analysis.ts`, `db/analysis.ts`, `app/api/investigations/[id]/analysis/route.ts`, `components/investigation-analysis.tsx`, `tests/error-fingerprint.test.ts`, `tests/log-analysis.test.ts`, `tests/analysis-db.test.ts`, `docs/DAY_3_HANDOFF.md`.
- **Files modified**: `db/uploads.ts` (fingerprint computed for `ERROR`/`FATAL` inserts), `components/investigation-detail.tsx` (mount analysis UI when completed), `tests/log-analysis.test.ts` (missing timestamp test), `docs/PROJECT_STATE.md`, `docs/IMPLEMENTATION_LOG.md`, `AGENTS.md`.
- **Schema/API changes**: no schema/migration changes; added `GET /api/investigations/:id/analysis`.
- **Tests executed**: `bun test` (65 pass), `bun run typecheck` (pass), `bun run lint` (pass), `bun run build` (pass).
- **Remaining work**: Day 4 (not started) and optional follow-ups in `docs/DAY_3_HANDOFF.md` (legacy fingerprint backfill, route-level integration tests).
- **Known issues**: pre-Day-3 events have null fingerprints and are excluded from error groups until re-uploaded/backfilled; `error_groups` remains unused; analysis is active-upload-only and heuristic (see `docs/PROJECT_STATE.md`).
- **Next recommended task**: wait for user review of Day 3 before starting Day 4.
