# Day 5 Handoff — End-to-End User Workflow

_Date: 2026-12-26. Status: implemented, tests/build green, awaiting review. Day 3 deterministic analysis and Day 4 AI investigation remain intact._

## Implementation

- **Log explorer API** (`GET /api/investigations/:id/events`, `app/api/investigations/[id]/events/route.ts`, `db/log-events.ts`, `lib/log-events.ts`):
  - Workspace-scoped via `getCurrentWorkspaceId()`; invalid UUID, missing workspace, or foreign/unknown investigation → `404 NOT_FOUND`.
  - Reads only the active upload snapshot (`getInvestigationViewForWorkspace`); staged events from an in-progress replacement are never returned. No active upload → empty page (`activeUploadId: null`, `items: []`, `total: 0`).
  - Query params validated strictly by `listLogEventsQuerySchema` (`lib/validation.ts`):
    - `page` default `1` (positive integer)
    - `pageSize` default `25`, max `100`
    - `level` one or comma-separated `TRACE`/`DEBUG`/`INFO`/`WARN`/`ERROR`/`FATAL` (case-insensitive, deduplicated)
    - `search` trimmed, max `200` chars, case-insensitive substring over `message` and `service` (literal match, `%`/`_` not wildcards)
    - `from` / `to` inclusive ISO-8601 event-time bounds; `from <= to` enforced
    - Unknown params rejected with `400 VALIDATION_ERROR`.
  - DB runs count + page queries in parallel, ordered `timestamp DESC, id DESC` for deterministic pagination. New index `log_events_upload_level_timestamp_idx` on `(upload_id, level, timestamp)`.
  - Response shape: `{ investigationId, activeUploadId, items: [{ id, timestamp, level, service, message, metadata, fingerprint }], page, pageSize, total, totalPages, hasNextPage, hasPreviousPage }`.
- **Log explorer UI** (`components/log-explorer.tsx`, mounted on `components/investigation-detail.tsx` when `COMPLETED`, keyed to active upload identity/total):
  - Severity select, message/service search, local-time from/to `datetime-local` inputs converted to ISO, Apply/Clear buttons, client-side reversed-range validation.
  - Loading, updating, error + retry, filtered-empty, and no-events states.
  - Event rows show level badge, local timestamp (with ISO title), service, message, event ID, and collapsible metadata/fingerprint.
  - Previous/Next pagination with page indicator and result range; never fetches the whole dataset.
- **Upload workflow** (`components/investigation-detail.tsx`, `lib/investigation-dto.ts`):
  - `maxUploadBytes` added to `InvestigationDto` and `InvestigationStatusDto` from `getMaxUploadBytes()`; detail UI shows dynamic max-size copy.
  - Client-side validation before upload: `.jsonl`/`.ndjson` extension, non-empty, size ≤ `maxUploadBytes`; clear error messages.
  - Selected filename/size display with Remove control.
  - Duplicate-submit guard in handler and disabled button while uploading/processing; `409` refreshes status.
  - Upload accepted (`202`) shows a distinct notice while background processing continues; status polling updates queued/processing/completed/failed states.
  - Failed state explains how to retry; replacement-failure notice preserved.
- **Dashboard** (`app/page.tsx`):
  - Shows event count for every investigation (including 0), failed error message, and failed-replacement hint while previous events remain.
  - Auto-refreshes every 3s while any investigation is `PROCESSING` (silent refresh; transient errors do not clear the list).
  - Existing create/list/open/empty/loading/error states preserved.
- **AI UI** (`components/investigation-investigator.tsx`): added duplicate-submit guard and clears the previous result when a new question starts; existing Day 4 structured findings/evidence/uncertainty/error rendering unchanged.
- **Shared upload directory**:
  - Documented in `README.md`, `.env.example`, and `AGENTS.md`: API server and worker must resolve `UPLOAD_DIR` to the same filesystem path. Locally both run from repo root (`.uploads`); containerized deployments must mount the same named volume at the same absolute path in both services.
  - Worker logs its resolved upload directory on startup (`worker/ingestion-worker.ts`).
  - Verified locally end-to-end: API accepted upload (`202`), worker read the file and completed ingestion (`COMPLETED`, 40 events).

## Schema changes

Migration `drizzle/20261226102803_day5_log_events_explorer_index/migration.sql` (generated with `bun run db:generate --name day5_log_events_explorer_index`, applied with `bun run db:migrate`):

```sql
CREATE INDEX "log_events_upload_level_timestamp_idx" ON "log_events" ("upload_id","level","timestamp");
```

No table/column changes.

## API contract — `GET /api/investigations/:id/events`

Query example: `/api/investigations/<uuid>/events?page=2&pageSize=25&level=ERROR,FATAL&search=payment&from=2024-01-15T10:00:00.000Z&to=2024-01-15T11:00:00.000Z`

Success `200`:

```json
{
  "investigationId": "uuid",
  "activeUploadId": "uuid | null",
  "items": [
    {
      "id": "uuid",
      "timestamp": "ISO",
      "level": "ERROR",
      "service": "checkout",
      "message": "...",
      "metadata": {},
      "fingerprint": "sha256 | null"
    }
  ],
  "page": 2,
  "pageSize": 25,
  "total": 40,
  "totalPages": 2,
  "hasNextPage": false,
  "hasPreviousPage": true
}
```

| Case | HTTP | Code |
| --- | --- | --- |
| Invalid UUID, no workspace cookie, or investigation not in workspace | 404 | `NOT_FOUND` |
| Invalid query params (pagination, level, search length, date, reversed range, unknown key) | 400 | `VALIDATION_ERROR` |

## Tests executed

- `bun test tests/log-events-query.test.ts tests/log-events-db.test.ts` — 8 pass (4 + 4).
- `bun test` (worker stopped) — **101 pass, 0 fail** (534 expect calls, 14 files).
- `bun run typecheck` — pass.
- `bun run lint` — pass.
- `bun run build` — pass (Next.js 16.5.3; `/api/investigations/[id]/events` dynamic route present).
- Manual E2E smoke test against running dev server + worker: create investigation → upload 40-event JSONL (`202`) → worker completed (`COMPLETED`, 40 events) → events pagination/filter/search/time-range/validation error → analysis → real Groq AI run (`201`, verified findings/evidence).

## Remaining limitations / follow-ups

- Log explorer uses offset pagination and case-insensitive `position()` substring search (no full-text/trigram index); scans only the active upload, bounded by the upload size cap.
- No sort options or metadata search in the explorer.
- No route-handler/UI integration tests; service-level DB tests cover query logic and isolation.
- Dashboard/detail polling only (no SSE/websocket).
- Pre-existing gaps unchanged: rename UI missing, no AI run history endpoint/page, legacy null fingerprints, no auth/rate limiting, deletion during processing may orphan temp files.

## Next recommended task

Await user review of Day 5 before starting further work. Likely follow-ups: route-handler integration tests, rename control, AI run history, and optional full-text search index if log volumes grow.
