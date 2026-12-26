# Day 6 Handoff — Hardening, Shared Volume, Theme, and Tests

_Date: 2026-12-26. Status: implemented and verified; awaiting review. Day 3 deterministic analysis and Day 4 AI investigation remain intact and independent. Day 7 not started._

## Summary

Day 6 focused on reliability/data integrity, shared upload-volume verification, known-limitation cleanup, a consistent light/dark theme, and expanded test coverage without changing the existing two-process architecture or adding dependencies.

## Bugs discovered and fixes

1. **Deletion during processing / stale jobs could orphan temp upload files.**
   - `investigation_uploads` deletion only removed DB rows; the temp file stayed in `UPLOAD_DIR`, and a stale worker job had no `storageKey` to clean it up. There was also a crash window between writing a file and claiming the upload row.
   - Fix: `deleteInvestigationForWorkspace` now locks the investigation row in a transaction, returns `{ deleted, storageKeys }`, and the DELETE route calls `deleteUploadedFilesBestEffort` after commit. Upload jobs carry `{ uploadId, storageKey? }` (reconciliation re-enqueues with `storageKey`), stale/terminal jobs delete their file, and ingestion treats PostgreSQL `23503` (upload deleted mid-processing) as an unrecoverable no-op. Reconciliation runs `sweepUploadFiles`: terminal-row leftovers are removed immediately, unreferenced generated-format files older than 10 minutes are removed, while files for `PENDING`/`PROCESSING` rows and unrelated files are preserved.
2. **`GET /api/investigations/:id/events` silently ignored unknown query params.**
   - The route only copied a fixed key list into the strict schema, so `?foo=bar` was not rejected. It now passes every supplied parameter to `listLogEventsQuerySchema`, which rejects unknown keys with `400 VALIDATION_ERROR`.
3. **Log explorer had no sort control/API even though useful deterministic ordering was needed.**
   - Added a closed enum `sort` (`newest` default, `oldest`, `severity`) validated by Zod and mapped in `db/log-events.ts` via a `switch` to fixed SQL orderings (never raw input interpolation). `LogEventsPageDto` now includes `sort`, and the explorer has a sort selector and active-upload-only copy.
4. **Rename UI was missing despite `PATCH` API support.**
   - Added an inline rename control on the detail page with trimmed 1–255 validation, loading/error states, and refreshed investigation name.
5. **AI run history was not exposed.**
   - Added workspace-scoped `GET /api/investigations/:id/runs` (latest 20 default, max 50, newest first) and a "Recent runs" panel. Historical views show stored findings and selected evidence IDs and state that the original evidence payload is only returned for the active request (not persisted).
6. **Legacy `ERROR`/`FATAL` events with `fingerprint = NULL` were omitted from error groups.**
   - Added `lib/fingerprint-backfill.ts` and `scripts/backfill-fingerprints.ts` (`bun run db:backfill-fingerprints`): keyset batches by `id`, computes `computeLogFingerprint`, updates only still-NULL rows, leaves non-error rows untouched, and is idempotent/non-destructive.
7. **No abuse throttling on expensive endpoints.**
   - Added Redis fixed-window per-workspace rate limiting (`lib/rate-limit.ts`) for upload and AI runs (defaults 10/min and 5/min; env-overridable). Lua `INCR`+`PEXPIRE`, 1s timeout fail-open with server log, `429 RATE_LIMITED` + `Retry-After` + details `{ retryAfterSeconds, limit }`. Explicitly throttling only — not authentication.
8. **UI used hardcoded light-oriented palette utilities with no theme feature.**
   - Replaced with semantic CSS variables/tokens in `app/globals.css` (light `:root`, dark `.dark`, `@theme inline`), added an accessible System/Light/Dark selector in the root layout with `localStorage` persistence and system-preference handling, and a blocking inline `<head>` script to set `.dark`/`color-scheme` before first paint (no wrong-theme flash).
9. **No full Docker stack or shared upload volume definition.**
   - Added `Dockerfile`, `.dockerignore`, and `api`/`worker` Compose services under the `app` profile, both mounting the same named volume `uploads_data` at `/app/.uploads` with `UPLOAD_DIR=/app/.uploads`; `api` runs migrations before `next start`. `db:up` remains DB/Redis-only. Next.js production builds inside Docker needed a build-time `DATABASE_URL` for route configuration collection; it is set as a build `ARG` placeholder only (not baked as a runtime ENV; `.env` is excluded from the build context).
10. **Build/lint/test issues found and fixed during verification.**
    - Theme toggle lint (`setState` synchronously in effect) replaced with `useSyncExternalStore`; fixed TypeScript generic typing.
    - Updated workspace-isolation tests for the new `{ deleted, storageKeys }` delete result.
    - Fixed a brittle `log-events-db` test that assumed unique timestamps for oldest sort; it now verifies deterministic timestamp/id ordering.
    - Tests touching BullMQ fail if any worker is consuming the queue (verified with the Docker worker running: job-lock error and route upload consumed by the container worker which cannot see the host test `UPLOAD_DIR`). Run `bun test` with local and Docker workers stopped; this is documented in `AGENTS.md`.

## Shared upload volume verification

- Compose defines named volume `uploads_data` mounted at `/app/.uploads` in both `api` and `worker` with `UPLOAD_DIR=/app/.uploads`; neither service uses a separate volume at the same path.
- `docker inspect` confirmed both containers mount `trace_lens_uploads_data` → `/app/.uploads` read-write.
- Cross-container check: API wrote `/app/.uploads/perm-probe`, worker read the exact content (`shared-volume-probe`); the file persisted across `docker compose --profile app restart api worker` and was then removed by the worker.
- `docker compose --profile app up -d` (fresh build): Postgres/Redis healthy, API applied Drizzle migrations and started on port 3000, worker logged `uploadDir=/app/.uploads`.
- `VERIFY_COMPOSE_SERVICE=worker bun run verify:shared-volume` passed twice (including against the final rebuilt image):
  - Created a workspace/investigation through the HTTP API.
  - Uploaded JSONL with 3 valid lines + 1 malformed line (`202`, deterministic job ID).
  - Worker processed the file across containers: 3 events, 1 malformed line skipped.
  - Events API (`sort=severity`) and deterministic analysis reflected the active upload.
  - Deleting the investigation removed the generated file; the script confirmed it was absent from the worker container's `/app/.uploads`, and the volume was empty afterward.
- Local development sharing remains repo-root `.uploads` for both `bun run dev`/`next start` and `bun run worker`; run both from the repo root or set the same absolute `UPLOAD_DIR`.

## Theme details

- Semantic tokens in `app/globals.css`: page/card/nested surfaces, text hierarchy, borders, primary/hover/focus, muted, destructive, success/warning/danger/info backgrounds/foregrounds/borders, code block colors, and chart/data-viz tokens (`chart-1..5`, `chart-event`, `chart-error`, `chart-spike`, `chart-spike-ring`, `chart-empty`, `chart-track`). Light values in `:root`, dark overrides in `.dark`, mapped through `@theme inline`.
- `components/theme-toggle.tsx`: accessible labeled `<select id="theme-toggle">` fixed top-right with System/Light/Dark; explicit choices stored in `localStorage` key `tracelens-theme`; removing storage restores System; listens for `storage` and `matchMedia` changes; storage failures degrade gracefully without persistence.
- `app/layout.tsx`: blocking inline script applies `dark` class and `colorScheme` from stored preference or `prefers-color-scheme` before paint.
- Migrated dashboard, detail page, analysis charts/timeline, log explorer, investigator, status badges, and new log level badges to tokens; grep confirmed no remaining hardcoded zinc/red/amber/emerald/sky/white/black utility classes in `*.tsx`.
- Verified with headless Edge (CDP) screenshots of the dashboard and a seeded detail page in light, dark, and System-dark modes: DOM state reported `dark:false/colorScheme:light/select:light`, `dark:true/colorScheme:dark/select:dark`, and `dark:true/colorScheme:dark/select:system` respectively; visual inspection confirmed readable, consistent light and dark rendering of cards, charts, timeline, explorer, AI panel, and recent runs. Demo seed data was removed after verification.

## Reliability and test coverage added

- `tests/cleanup.test.ts`: deletion returns/removes all upload files; sweep removes terminal leftovers and aged unreferenced generated files while keeping `PENDING`/`PROCESSING` files, recent orphans, and unrelated files.
- `tests/storage.test.ts`: interrupted/partial multipart upload aborts and leaves no temp file (existing tests cover empty files, oversized files, unsupported extensions/MIME, missing file, and path-like filenames).
- `tests/ingestion.test.ts`: added `23503` deleted-upload FK violation as unrecoverable; existing tests cover missing file, no valid events, stale/terminal uploads, retryable failure safety, finalization failure propagation, and unique job IDs.
- `tests/rate-limit.test.ts`: allow/block windows, key namespacing, per-workspace/scope isolation, `429` JSON + `Retry-After`, fail-open degraded decision on store error, env parsing/fallbacks.
- `tests/routes.integration.test.ts` (route-handler tests, not browser E2E): workspace isolation and 404s across detail/status/analysis/events/runs/PATCH; rename validation/update; events unknown-param and invalid sort rejection plus empty-state shape; upload rejection for unsupported extension; upload → in-process ingestion → status/events/analysis; mocked-provider AI run + history + invalid input + empty-evidence failed run; route-level AI 429 with `Retry-After`; delete then 404.
- `tests/fingerprint-backfill.test.ts`: idempotent backfill, equivalent grouping, analysis visibility.
- `tests/log-events-query.test.ts` / `tests/log-events-db.test.ts`: sort validation/default/ordering, unknown-param rejection updated for Day 6 contract.
- Day 3/Day 4 edge verification used existing + expanded tests: fingerprint normalization/grouping/separation, empty datasets, bucket boundaries/gap fill, spike edge cases, timeline ordering, active-upload scoping, cross-workspace/investigation isolation; bounded evidence/context, malformed model output, fabricated/foreign evidence IDs, provider timeout/failure, failed-run persistence, uncertainty handling, and run retrieval. All LLM tests use mocked fetch/clients; no paid provider calls were made.

## Files created

- `.dockerignore`, `Dockerfile`
- `components/theme-toggle.tsx`, `components/log-level-badge.tsx`
- `lib/rate-limit.ts`, `lib/fingerprint-backfill.ts`
- `scripts/backfill-fingerprints.ts`, `scripts/verify-shared-upload-volume.ts`
- `tests/cleanup.test.ts`, `tests/fingerprint-backfill.test.ts`, `tests/rate-limit.test.ts`, `tests/routes.integration.test.ts`
- `docs/DAY_6_HANDOFF.md`

## Files modified

- Config/docs: `.env.example`, `package.json`, `docker-compose.yml`, `README.md`, `AGENTS.md`, `docs/PROJECT_STATE.md`, `docs/IMPLEMENTATION_LOG.md`
- API/validation: `app/api/investigations/[id]/route.ts`, `app/api/investigations/[id]/events/route.ts`, `app/api/investigations/[id]/runs/route.ts`, `app/api/investigations/[id]/upload/route.ts`, `lib/api.ts`, `lib/validation.ts`
- DB: `db/investigations.ts`, `db/uploads.ts`, `db/runs.ts`, `db/log-events.ts`
- Lib/worker: `lib/storage.ts`, `lib/queue.ts`, `lib/ingestion.ts`, `lib/ingestion-reconcile.ts`, `lib/log-events.ts`, `worker/ingestion-worker.ts`
- Theme/UI: `app/globals.css`, `app/layout.tsx`, `app/page.tsx`, `app/investigations/[id]/page.tsx`, `components/status-badge.tsx`, `components/investigation-detail.tsx`, `components/investigation-analysis.tsx`, `components/log-explorer.tsx`, `components/investigation-investigator.tsx`
- Tests updated: `tests/ingestion.test.ts`, `tests/ingestion-reconcile.test.ts`, `tests/log-events-db.test.ts`, `tests/log-events-query.test.ts`, `tests/storage.test.ts`, `tests/workspace-isolation.test.ts`

## Database and API changes

- **Database**: no schema changes, no migrations, no destructive data changes. Existing data preserved. Legacy fingerprint backfill is opt-in via `bun run db:backfill-fingerprints`.
- **New API**: `GET /api/investigations/:id/runs` → `200 { runs }` (newest first; latest 20 default, max 50); `404` for invalid UUID/missing workspace/foreign investigation.
- **Changed API**:
  - `GET /api/investigations/:id/events`: adds validated `sort` query param and `sort` response field; unknown query params now `400 VALIDATION_ERROR` (previously ignored); all other params/response fields unchanged.
  - `POST /api/investigations/:id/upload` and `POST /api/investigations/:id/runs`: may return `429 RATE_LIMITED` with `Retry-After` header and `error.details { retryAfterSeconds, limit }`; existing success/error contracts unchanged.
  - `DELETE /api/investigations/:id`: still `204`; now removes upload files after commit.
- **Internal**: BullMQ job payload `{ uploadId, storageKey? }` (job ID remains `ingest-${uploadId}`); delete result type `{ deleted, storageKeys }`; new env vars `RATE_LIMIT_UPLOAD_MAX`, `RATE_LIMIT_UPLOAD_WINDOW_MS`, `RATE_LIMIT_AI_MAX`, `RATE_LIMIT_AI_WINDOW_MS`; new scripts `stack:up`, `stack:down`, `verify:shared-volume`, `db:backfill-fingerprints`.

## Verification results (actual)

Environment: local Postgres/Redis via Docker Compose running; local worker and Docker `api`/`worker` stopped before `bun test`; Windows host, Bun 1.4.5.

- `bun test` → **119 pass, 0 fail**, 683 `expect()` calls, 18 files, 1.47s (DB-backed and Redis-backed tests ran; expected mocked AI/failure/rate-limit error logs printed to stderr).
- `bun run typecheck` → pass (exit 0).
- `bun run lint` → pass (exit 0).
- `bun run build` → pass (Next.js 16.5.3; routes `/`, `/_not-found`, `/api/investigations`, `/api/investigations/[id]`, `/api/investigations/[id]/analysis`, `/api/investigations/[id]/events`, `/api/investigations/[id]/runs`, `/api/investigations/[id]/status`, `/api/investigations/[id]/upload`, `/investigations/[id]`).
- `docker compose --profile app build` → pass (Bun 1.4.5-slim base; migrate/start/worker commands; build ARG placeholder for Next build).
- `docker compose --profile app up -d` → Postgres/Redis healthy, `project-api` and `project-worker` up, migrations applied, worker `uploadDir=/app/.uploads`.
- `VERIFY_COMPOSE_SERVICE=worker bun run verify:shared-volume` → pass (exit 0); shared volume lifecycle verified; worker container `/app/.uploads` empty afterward.
- Cross-container write/read/restart persistence probe with `docker compose exec` → pass.
- Headless Edge theme verification (light/dark/system-dark on dashboard + detail) → pass; screenshots and DOM checks as described above.
- Worker-stopped note: with the Docker worker running, `bun test` showed unrelated BullMQ interference (2–3 failures: locked job in reconciliation test, upload race in route test); stopping workers yielded the 119/0 result above.

## Limitations — fixed vs deferred

Fixed in Day 6:

- Deletion during processing temp-file cleanup and orphan sweep.
- Unknown-param rejection in events API; validated server-side sort.
- Rename UI.
- AI run history endpoint + UI (with historical evidence-payload caveat).
- Legacy fingerprint backfill tool.
- Minimal per-workspace rate limiting on upload and AI run.
- Consistent light/dark theme with no-flash initialization and persistence.
- Docker Compose full stack with verified shared upload volume.
- Route-handler integration tests and parser/storage/reconciliation/cleanup/rate-limit/fingerprint tests.

Deferred / remaining limitations (documented in `docs/PROJECT_STATE.md`):

- No authentication/RBAC; anonymous cookie workspace is not a security boundary. Rate limiting is abuse throttling only, fixed-window, fail-open on Redis errors, and covers only upload/AI run endpoints; other routes and multi-replica proxying need real deployment protections (TLS, reverse proxy, WAF/limiters).
- Log explorer still uses offset pagination and `position()` substring search (no full-text/trigram index, no metadata search, no cursor pagination).
- Historical AI runs do not persist the selected evidence payload; no dedicated run-detail route; provider retry/backoff not added; no live provider tests.
- Shared volume verification is single Docker host only; multi-host deployments must supply an equivalent shared filesystem mounted at the same absolute path with matching permissions. Containers run as root; API startup migrations assume a single API replica for migration concurrency. Worker startup reconciliation can race initial API migrations on a brand-new database but self-heals on the next interval.
- Upload history API/UI still absent; `error_groups` table still unused; no workspace cascade; reconciliation conservative edge for `completed` job with non-terminal row remains.
- No browser E2E suite; theme verification was via headless screenshots/DOM checks and route-handler tests.

## Remaining deployment risks

- Public deployment without authentication exposes all workspace data to anyone with a workspace cookie and allows anonymous resource creation; add auth/access control and TLS/reverse-proxy protections before internet exposure.
- Rate limiting fails open when Redis is unavailable and does not throttle other endpoints; do not rely on it as a security control.
- Shared upload storage must be genuinely shared across API/worker processes (same path and permissions); misconfiguration causes missing-file ingestion failures. Named-volume setup here is single-host.
- `.env` is excluded from Docker build context; secrets must be supplied at runtime through environment/secret management.
- Run `bun test` only with workers stopped; DB/Redis-backed tests need `bun run db:up` and `.env`.

## Next recommended task

Await Day 6 review. Deferred follow-ups after review: authentication/deployment hardening, full-text/cursor pagination if data grows, optional AI evidence-payload persistence, provider retries, and multi-host shared-storage guidance. Do not start Day 7 without confirmation.
