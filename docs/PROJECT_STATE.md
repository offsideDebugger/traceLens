# TraceLens Project State

_Last updated: 2026-12-26 (Day 3 deterministic log analysis implemented; Day 4 not started)._

## Implemented features

- **Anonymous workspaces**: HTTP-only `trace_lens_workspace` cookie (1 year, SameSite Lax, secure in production). Workspace rows are created lazily only by `GET`/`POST /api/investigations`; all other routes return `404` for unknown or mismatched workspaces.
- **Investigations**: list with latest/active upload summary, create, get detail, rename via API, delete (cascades uploads and events). Dashboard UI lists/creates; detail UI shows status, counts, upload form, delete, and replacement-failure notice. No rename UI yet.
- **Uploads**: streaming multipart upload (Busboy) to `UPLOAD_DIR` (default `.uploads`) using server-generated key `${investigationId}-${uploadId}.jsonl`; validates multipart, one file, `.jsonl`/`.ndjson` extension, MIME allowlist, non-empty file, configurable `MAX_UPLOAD_BYTES` (default 10 MB). Original filename sanitized and stored as metadata only. One in-progress upload per investigation (`409 ALREADY_PROCESSING`), enforced by row lock + partial unique index. Route returns `202` with investigation DTO and deterministic `jobId`.
- **Upload generations**: each upload is a row in `investigation_uploads`; events are staged under `log_events.upload_id`. Successful completion atomically activates the new upload and deletes old/superseded generations (cascade events). Failed replacement deletes only its staged events and leaves the previous active snapshot intact; `latestUpload` stays visible.
- **JSONL parser** (`lib/log-parser.ts`): streaming line reader; Zod validation; normalizes levels (`TRACE`–`FATAL`, aliases, numeric 10–60, missing → `INFO`); timestamps from ISO-8601 (timezone optional), epoch seconds (`<1e11`) or milliseconds; rejects missing/invalid timestamps and calendar-invalid dates; requires `message`; `service` trimmed/truncated; `requestId`, `route`, `statusCode` (100–599) and unknown top-level fields merged into `metadata`; blank lines skipped; malformed lines counted; no valid events → `NoValidLogEventsError` (mapped to unrecoverable failure with safe message).
- **Ingestion worker + queue**: BullMQ queue `log-ingestion`, job `ingest-jsonl`, data `{ uploadId }`, deterministic job id `ingest-${uploadId}`, attempts 3 with 2s exponential backoff, completed jobs retained 24h/1000, failed 7d/1000. Separate process (`bun run worker`) with `INGESTION_CONCURRENCY` (default 2), batched inserts (`INGESTION_BATCH_SIZE`, default 500). Retries clear and re-insert only that upload's staged events. Skips stale/missing/terminal uploads. Unrecoverable errors fail immediately; errors mapped to safe messages; terminal failure persisted before temp file deletion.
- **Reconciliation** (`lib/ingestion-reconcile.ts`): worker runs on startup and every 60s; lists up to 100 non-terminal uploads; re-enqueues `PENDING` rows missing their job; fails `PROCESSING` rows with missing job after 5 min grace; finalizes non-terminal rows whose BullMQ job is `failed`/`completed` as `FAILED`; cleans temp file only after durable failure state.
- **Status polling UI**: detail page polls `/api/investigations/:id/status` every 1500 ms while display status is `PROCESSING`, updating counts/filename/error/latestUpload. Shows `COMPLETED` + failed replacement banner.
- **Deterministic log analysis (Day 3)**:
  - `ERROR`/`FATAL` events receive a deterministic SHA-256 fingerprint at insert time (`lib/error-fingerprint.ts`). Messages and stack traces are normalized (UUIDs, timestamps/dates, emails, URLs, IPv4, long hex, prefixed IDs, numbers/units → placeholders) before hashing with level + normalized message + normalized stack. Missing/empty messages hash safely as `<empty>`.
  - Recurring error groups are aggregated on demand from the active upload's `log_events` via SQL `GROUP BY fingerprint, level` (`db/analysis.ts`): fingerprint, representative message (earliest event), count, firstSeen, lastSeen, level. Ordered by count desc, last seen desc, fingerprint asc.
  - Time distribution uses SQL bucket aggregation over the active upload with `chooseBucketSeconds` (60s/5m/15m/1h/6h/1d/7d/30d by range, capped at 500 buckets). Empty buckets are filled in `buildTimeBuckets`; empty datasets return no buckets. Invalid/missing timestamps are rejected by the parser before storage and analysis queries also filter `timestamp IS NOT NULL`.
  - Spike detection (`detectSpikes`) flags a bucket when count ≥ max(5, baselineMean + 3 × baselineStdDev) and count ≥ 2 × baselineMean (or ≥5 when baseline mean is 0), using the up to 6 preceding buckets (minimum 3 baseline buckets). Runs separately for error counts (`error_spike`) and total volume (`volume_spike`).
  - Incident timeline (`buildIncidentTimeline`) merges spikes and up to 5 recurring error groups (count ≥ 2) chronologically with deterministic tie-breaking.
  - `GET /api/investigations/:id/analysis` exposes the analysis; `components/investigation-analysis.tsx` renders summary counts, recurring error groups, a pure-CSS event frequency bar strip with error overlay/spike highlight and legend, and the incident timeline on the detail page once an investigation is `COMPLETED`.
- **Validation/API helpers**: UUID checks, strict Zod schemas, consistent `{ error: { code, message, details? } }` responses, generic 500 handling with server-side logging.
- **Tests**: Bun test suites for parser, storage, ingestion processing, reconciliation, upload generations (DB-backed), workspace isolation (DB-backed), fingerprinting, pure analysis logic, and DB-backed log analysis.

## Database schema and relationships

Defined in `db/schema.ts`; three generated migrations under `drizzle/` (no new migration in Day 3).

| Table | Columns (key points) | Relationships / constraints |
| --- | --- | --- |
| `workspaces` | `id` uuid PK, `created_at` timestamptz | Parent of investigations |
| `investigations` | `id` uuid PK, `workspace_id` uuid NOT NULL, `name` varchar(255), `created_at` timestamptz | FK `workspace_id` → `workspaces.id` (no cascade); indexes `(workspace_id, created_at)`, `(created_at)` |
| `investigation_uploads` | `id` uuid PK (supplied by app), `investigation_id` uuid NOT NULL, `status` enum `upload_status` (`PENDING`/`PROCESSING`/`COMPLETED`/`FAILED`), `is_active` bool, `filename` varchar(500), `storage_key` text nullable, `total_events` int, `malformed_lines` int, `error_message` text, `created_at`/`started_at`/`finished_at` timestamptz | FK `investigation_id` → `investigations.id` ON DELETE CASCADE; partial unique index one in-progress (`PENDING`/`PROCESSING`) per investigation; partial unique index one active per investigation; check `is_active` implies `COMPLETED`; index `(investigation_id, created_at)`; `storage_key` nullable only for migrated legacy terminal rows |
| `log_events` | `id` uuid PK, `upload_id` uuid NOT NULL, `timestamp` timestamptz NOT NULL, `level` enum `log_level` (`TRACE`/`DEBUG`/`INFO`/`WARN`/`ERROR`/`FATAL`), `service` varchar(255) nullable, `message` text, `metadata` jsonb default `{}`, `fingerprint` varchar(64) nullable (now populated for `ERROR`/`FATAL` at insert) | FK `upload_id` → `investigation_uploads.id` ON DELETE CASCADE; indexes on `timestamp`, `level`, `fingerprint`, `(upload_id, timestamp)` |
| `error_groups` | `id` uuid PK, `investigation_id` uuid NOT NULL, `fingerprint` varchar(64), `title` varchar(500), `level` log_level, `count` int, `first_seen`/`last_seen` timestamptz | FK → `investigations.id` ON DELETE CASCADE; unique `(investigation_id, fingerprint)`; indexes on investigation and count. **Defined but still unused** — grouping is computed on demand from the active upload's `log_events` to avoid stale rollups across upload generations. |
| `investigation_runs` | `id` uuid PK, `investigation_id` uuid NOT NULL, `question` text, `status` enum `run_status`, `summary` text, `hypotheses` jsonb default `[]`, `created_at` timestamptz | FK → `investigations.id` ON DELETE CASCADE; indexes on investigation and created_at. **Defined but unused (Day 4 scope).** |

Enums: `upload_status` and `run_status` share values `PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`; `log_level` as above. Migration history: initial schema (`20261224110204_true_betty_brant`), workspaces + investigation metadata columns (`20261225054849_nervous_thunderbird`), upload generations refactor that drops investigation status/filename/counts columns and removes `investigation_status` enum (`20261225091301_upload_generations`). Day 3 reused existing `log_events.fingerprint` column/index, so no schema change or migration was required.

## API routes

All handlers return JSON errors via `lib/api.ts`; invalid UUID or unknown/mismatched workspace returns `404 NOT_FOUND`.

| Route | Responsibilities |
| --- | --- |
| `GET /api/investigations` (`app/api/investigations/route.ts`) | `getOrCreateWorkspaceId`; lists workspace investigations with active/latest upload views; returns `{ investigations: InvestigationDto[] }` |
| `POST /api/investigations` (`app/api/investigations/route.ts`) | `readJsonBody`; validate strict `{ name }` (trim, 1–255); `getOrCreateWorkspaceId`; create investigation; return `201` `InvestigationDto` |
| `GET /api/investigations/:id` (`app/api/investigations/[id]/route.ts`) | Existing workspace only; scoped view; returns `InvestigationDto` |
| `PATCH /api/investigations/:id` | Validates `{ name }`; scoped rename; returns updated `InvestigationDto` |
| `DELETE /api/investigations/:id` | Scoped delete; cascades uploads/events; returns `204` |
| `POST /api/investigations/:id/upload` (`.../[id]/upload/route.ts`) | Existing workspace/investigation; fast-path + atomic claim conflict `409`; streams file via `storeUpload`; claims upload row; enqueues job (enqueue failure logged, not rolled back — reconciler recovers); returns `202 { investigation, jobId }` |
| `GET /api/investigations/:id/status` (`.../[id]/status/route.ts`) | Existing workspace only; returns `InvestigationStatusDto` (`id`, derived status, totals, filename, malformed lines, error message, `latestUpload`) |
| `GET /api/investigations/:id/analysis` (`.../[id]/analysis/route.ts`) | Existing workspace only; returns `InvestigationAnalysisDto` for the active upload, or empty analysis when no active upload. Shape: `{ investigationId, activeUploadId, totalEvents, errorEvents, firstEventAt, lastEventAt, bucketSeconds, errorGroups: [{ fingerprint, message, level, count, firstSeen, lastSeen }], timeDistribution: { bucketSeconds, buckets: [{ start, end, totalEvents, errorEvents }] }, spikes: [{ kind, bucketStart, bucketEnd, count, baselineMean, threshold, ratio }], timeline: [{ id, timestamp, kind, title, description, count, level, fingerprint, message }] }` |

DTO derivation in `lib/investigation-dto.ts`: in-progress latest → `PROCESSING`; active upload present → `COMPLETED`; failed latest with no active → `FAILED`; completed latest with no active → `COMPLETED`; otherwise `PENDING`. Summary prefers active upload, falling back to latest. `errorMessage` shown only when there is no active upload and latest failed (`latestUpload.errorMessage` always carries failure detail).

## Worker and queue flow

1. `POST /upload` streams request body through `storeUpload` to `UPLOAD_DIR` and claims `investigation_uploads` row (`PENDING`, `is_active=false`).
2. `enqueueIngestionJob` adds BullMQ job `ingest-jsonl` with id `ingest-${uploadId}` to queue `log-ingestion` (Redis URL from `REDIS_URL`, default `redis://localhost:6379`).
3. `worker/ingestion-worker.ts` fetches upload row by `uploadId`; missing or already terminal rows are skipped as stale jobs.
4. `processIngestionJob` (`lib/ingestion.ts`) calls `markUploadProcessing` (conditional on non-terminal), clears staged events for idempotency, streams/parses file in batches and inserts events, then `completeUploadById`. `insertUploadLogEvents` (`db/uploads.ts`) computes fingerprints for `ERROR`/`FATAL` events before insert.
5. Worker deletes temp file after completion or after final failure persistence. On retryable errors it rethrows for BullMQ retry; on final attempt or `UnrecoverableIngestionError` it calls `finalizeIngestionFailure` first. Unrecoverable errors throw BullMQ `UnrecoverableError`.
6. `reconcileIngestionState` heals missing job enqueues and orphaned/terminal-job non-terminal rows every 60s. Worker handles SIGINT/SIGTERM: closes timer, worker, queue, DB connection.

## Important utilities

| File | Purpose |
| --- | --- |
| `lib/log-parser.ts` | `parseLogLine`, `parseJsonlFile`, `parseJsonlContent`, `NoValidLogEventsError`, level/timestamp normalization |
| `lib/error-fingerprint.ts` | `isErrorLogLevel`, `normalizeFingerprintInput`, `computeLogFingerprint` — deterministic error fingerprinting |
| `lib/log-analysis.ts` | Pure Day 3 engine + DTO types: `chooseBucketSeconds`, `alignBucketStart`, `buildTimeBuckets`, `detectSpikes`, `DEFAULT_SPIKE_CONFIG`, `buildSpikes`, `buildIncidentTimeline`, `createEmptyAnalysis` |
| `db/analysis.ts` | SQL-aggregated queries (`getLogEventRangeForUpload`, `getErrorGroupsForUpload`, `getBucketCountsForUpload`) and workspace-scoped orchestrator `getInvestigationAnalysisForWorkspace` |
| `lib/storage.ts` | `storeUpload`, `resolveUploadPath` (path-traversal guard), `deleteUploadedFile`, `getUploadDir`, `getMaxUploadBytes`, `sanitizeOriginalFilename`, `UploadValidationError` |
| `lib/queue.ts` | Queue name/job name/attempt constants, `getIngestionJobId`, `getRedisConnectionOptions`, `getIngestionQueue`, `enqueueIngestionJob`, `closeIngestionQueue` |
| `lib/ingestion.ts` | `IngestionStore` abstraction, `dbIngestionStore`, `processIngestionJob`, `finalizeIngestionFailure`, `UnrecoverableIngestionError`, `getSafeFailureMessage`, `isUnrecoverableIngestionError` |
| `lib/ingestion-reconcile.ts` | `reconcileIngestionState` self-healing pass |
| `lib/workspace.ts` | Cookie name/options, `getCurrentWorkspaceId`, `getOrCreateWorkspaceId` |
| `lib/validation.ts` | `UUID_PATTERN`, `isUuid`, `createInvestigationSchema`, `investigationIdSchema`, `formatZodIssues` |
| `lib/api.ts` | `errorResponse`, `zodErrorResponse`, `notFoundResponse`, `handleRouteError`, `readJsonBody`, `ApiErrorBody` |
| `lib/investigation-dto.ts` | `toInvestigationDto`, `toInvestigationStatusDto`, display status/summary derivation |
| `lib/client-errors.ts` | `getApiErrorMessage` for client fetch handling |
| `db/investigations.ts` | Workspace-scoped investigation CRUD and `InvestigationView` builders |
| `db/uploads.ts` | Upload claim, progress/completion/failure transitions, event insert/clear (fingerprints error events), in-progress/list queries |
| `db/dbClient.ts` | Shared Drizzle client (global cached in non-production), `DATABASE_SSL` handling |
| `components/status-badge.tsx` | Status pill UI |
| `components/investigation-detail.tsx` | Detail page client component: load, polling, upload, delete; mounts analysis when completed |
| `components/investigation-analysis.tsx` | Day 3 UI: error groups, time distribution bars, spike indicators, incident timeline |

## Known bugs, limitations, unfinished work

- **Legacy event fingerprints**: events ingested before Day 3 have `log_events.fingerprint = NULL`; they still count in `totalEvents`/`errorEvents`, spikes, and time distribution, but are omitted from `errorGroups` and recurring-error timeline entries until re-uploaded/backfilled. No backfill migration was added.
- **Day 4 features not implemented**: no AI investigation-run creation/execution (`investigation_runs` unused); no natural-language investigation Q&A, hypotheses, or evidence UI.
- **Error grouping is event-derived**: `error_groups` table remains unused; every analysis request aggregates the active upload's events with three SQL queries. Fine for the 10 MB MVP upload cap; not precomputed.
- **Fingerprint coverage/heuristics**: only `ERROR`/`FATAL` events are fingerprinted and grouped (`WARN` excluded from error groups). Fingerprinting includes level, normalized message, and normalized stack (first 8 stack lines, max 1000 chars); service is not part of the hash. The same message with/without a stack or with different stack frames is a separate group. Normalization handles common variable tokens but not arbitrary quoted free-text values.
- **Analysis scope**: always the active upload snapshot; an in-progress replacement is excluded. Failed replacement leaves active analysis intact. Workspace and investigation scoping are enforced through `getInvestigationViewForWorkspace` and upload-id-scoped queries; no direct event access endpoint yet.
- **Spike detection is heuristic**: fixed internal defaults (`baselineBuckets: 6`, `minBaselineBuckets: 3`, `stddevMultiplier: 3`, `minSpikeCount: 5`, `minRatio: 2`), configurable via function arguments only (no UI/env config). Early buckets lacking 3 predecessors cannot spike; very high steady baselines require a ≥2× jump. Not ML.
- **Time distribution limits**: bucket widths are chosen from range thresholds and capped at 500 buckets; timestamps are aligned to bucket boundaries from the first event. Missing/invalid timestamps are rejected before ingestion (schema `timestamp NOT NULL`), so analysis never stores or buckets them.
- **UI limits**: error group list and timeline are not paginated (timeline capped at 100 entries; recurring errors in timeline capped at top 5 with count ≥ 2). Analysis UI loads only when investigation display status is `COMPLETED`.
- **Rename UI missing**: `PATCH /api/investigations/:id` exists but detail page has no rename control.
- **Hardcoded upload size copy**: detail UI always says "Maximum size: 10 MB." regardless of `MAX_UPLOAD_BYTES`.
- **Deletion during processing**: UI disables Delete while `PROCESSING`, but API allows `DELETE`; cascading delete removes upload row while worker/queue may still reference it. Worker treats missing upload as stale and returns without deleting source temp file (unknown key), potentially leaving an orphaned file in `UPLOAD_DIR`. Deleting an investigation generally does not immediately remove any in-flight temp file.
- **Upload route ordering**: upload body is streamed to disk before atomic claim; concurrent uploads can both write temp files, but only winner's persists and loser cleans up. Accepted design, worth keeping in mind.
- **No pagination/bounds on investigation/upload queries**: `getUploadsForInvestigations` returns all upload rows for listed investigations; `listNonTerminalUploads` capped at 100 per reconciliation pass.
- **No upload history API/UI**: previous successful/failed generations are deleted or replaced; API exposes only `activeUpload`/`latestUpload` summary (`latestUpload` DTO includes id/status/filename/errorMessage only).
- **No auth/rate limiting**: intentional anonymous browser cookie workspace; clearing cookies loses access to existing investigations.
- **No workspace cascade**: deleting a workspace (not exposed) would be blocked by `investigations.workspace_id` FK because no `ON DELETE CASCADE`.
- **Reconciliation edge**: a non-terminal upload whose BullMQ job state is `completed` is finalized as `FAILED` (conservative recovery if DB completion was not persisted, but doesn't promote staged events).
- **Test coverage gaps**: no route-handler/UI integration tests; DB-backed tests require local Postgres (`bun run db:up` and `.env`). Route validation/error handling is only indirectly covered.
- **Next.js 16 config**: `cacheComponents`, `partialPrefetching`, and `experimental.agentFeedback` enabled; AGENTS.md top blocks are CLI-managed.

## Next recommended task

Stop for Day 3 review (see `docs/DAY_3_HANDOFF.md`). Day 4 has not been started. After review, possible follow-ups: backfill/document legacy fingerprints, add route-level integration tests for `/analysis`, or proceed to the explicitly requested Day 4 scope when provided.
