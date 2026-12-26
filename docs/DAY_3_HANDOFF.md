# Day 3 Handoff — Deterministic Log Analysis

_Date: 2026-12-26. Status: implemented, tests/build green, awaiting review. Day 4 was not started._

## Implementation

- **Error fingerprinting** (`lib/error-fingerprint.ts`): deterministic SHA-256 fingerprint for `ERROR`/`FATAL` events, computed during `insertUploadLogEvents` (`db/uploads.ts`) and stored in existing `log_events.fingerprint`.
  - Normalizes UUIDs, timestamps/dates, emails, URLs, IPv4 addresses, long hex IDs, prefixed IDs (`req-...`, `user_...`, etc.), and numeric values/units to placeholders.
  - Hash input: version, level, normalized message (first line), normalized stack trace (metadata `stack`/`stackTrace`/`stack_trace`/`stacktrace` or nested `error`/`exception`/`cause`; or inline lines after the first message line), first 8 stack lines, max 1000 chars.
  - Missing/null/empty messages safely become `<empty>`.
  - Service is not part of the hash; level differences produce separate groups; stack presence/frames produce separate groups.
- **Recurring error grouping** (`db/analysis.ts: getErrorGroupsForUpload`): SQL aggregation over active upload only, `GROUP BY fingerprint, level`, count, min/max timestamp, earliest representative message. Sorted count desc, lastSeen desc, fingerprint asc.
- **Time distribution** (`lib/log-analysis.ts` + `db/analysis.ts`): SQL bucket counts using `floor((extract(epoch from timestamp) - startEpoch) / bucketSeconds)`, gap-filled in JS. Bucket widths: 60s (≤1h), 5m (≤6h), 15m (≤24h), 1h (≤7d), 6h (≤30d), 1d (≤180d), 7d (≤2y), 30d beyond; scaled up to keep ≤500 buckets. Empty dataset returns `buckets: []`. Missing/invalid timestamps are rejected by the parser (`log_events.timestamp NOT NULL`); queries also filter `timestamp IS NOT NULL`.
- **Spike detection** (`lib/log-analysis.ts: detectSpikes`): baseline = up to 6 preceding buckets (min 3). Threshold = `max(5, mean + 3 × stddev)` and `count ≥ 2 × mean` (or `≥5` if mean 0). Separate `error_spike` and `volume_spike` series. Configurable via `DEFAULT_SPIKE_CONFIG` / optional overrides.
- **Incident timeline** (`lib/log-analysis.ts: buildIncidentTimeline`): chronological merge of spikes and top 5 recurring error groups (count ≥ 2), deterministic tie-break, capped at 100 events.
- **UI** (`components/investigation-analysis.tsx`): summary counts/window, recurring error groups with level/count/first/last/fingerprint, pure-CSS event frequency bars (total + red error overlay + amber spike outline + legend), and incident timeline. Mounted in `components/investigation-detail.tsx` when status is `COMPLETED`; refreshes when upload status/id/total changes; loading/error/retry states.

## Schema changes

None. Reused existing `log_events.fingerprint varchar(64)` and its index. No migration generated. `error_groups` and `investigation_runs` remain unused.

## API contract

`GET /api/investigations/:id/analysis`

- Same workspace-cookie isolation as other detail routes: invalid UUID, missing workspace, or investigation not owned → `404 { error: { code: "NOT_FOUND", ... } }`.
- Response `200` (`InvestigationAnalysisDto`):

```json
{
  "investigationId": "uuid",
  "activeUploadId": "uuid | null",
  "totalEvents": 0,
  "errorEvents": 0,
  "firstEventAt": "ISO | null",
  "lastEventAt": "ISO | null",
  "bucketSeconds": 60,
  "errorGroups": [
    {
      "fingerprint": "64-char sha256",
      "message": "representative message",
      "level": "ERROR | FATAL",
      "count": 2,
      "firstSeen": "ISO",
      "lastSeen": "ISO"
    }
  ],
  "timeDistribution": {
    "bucketSeconds": 60,
    "buckets": [
      { "start": "ISO", "end": "ISO", "totalEvents": 0, "errorEvents": 0 }
    ]
  },
  "spikes": [
    {
      "kind": "error_spike | volume_spike",
      "bucketStart": "ISO",
      "bucketEnd": "ISO",
      "count": 10,
      "baselineMean": 1,
      "threshold": 5,
      "ratio": 10
    }
  ],
  "timeline": [
    {
      "id": "recurring_error:<fingerprint> | error_spike:<bucketStart> | volume_spike:<bucketStart>",
      "timestamp": "ISO",
      "kind": "recurring_error | error_spike | volume_spike",
      "title": "...",
      "description": "...",
      "count": 10,
      "level": "ERROR | null",
      "fingerprint": "string | null",
      "message": "string | null"
    }
  ]
}
```

When no active upload or no events: empty analysis (`activeUploadId` null or upload id, `totalEvents/errorEvents: 0`, null timestamps, empty arrays, `bucketSeconds: 60`).

## Important functions/locations

- `lib/error-fingerprint.ts`: `isErrorLogLevel`, `normalizeFingerprintInput`, `computeLogFingerprint`.
- `lib/log-analysis.ts`: `chooseBucketSeconds`, `alignBucketStart`, `buildTimeBuckets`, `detectSpikes`, `DEFAULT_SPIKE_CONFIG`, `buildSpikes`, `buildIncidentTimeline`, `createEmptyAnalysis`, DTO/types.
- `db/analysis.ts`: `getLogEventRangeForUpload`, `getErrorGroupsForUpload`, `getBucketCountsForUpload`, `getInvestigationAnalysisForWorkspace`.
- `db/uploads.ts`: `insertUploadLogEvents` computes fingerprints for `ERROR`/`FATAL` rows.
- `app/api/investigations/[id]/analysis/route.ts`: workspace-scoped GET handler.
- `components/investigation-analysis.tsx` + `components/investigation-detail.tsx`: UI integration.

## Query behavior

1. `getInvestigationViewForWorkspace` enforces workspace ownership and identifies active upload.
2. Range query: `count(*)`, error count, min/max timestamp for active upload (skips if 0 / no active upload).
3. Parallel queries: error groups aggregation + per-bucket counts aggregation.
4. No full event fetch; at most 3 analysis SQL queries per request.

## Tests executed

- `bun test tests/error-fingerprint.test.ts` — 6 pass.
- `bun test tests/log-analysis.test.ts` — 14 pass.
- `bun test tests/analysis-db.test.ts` — 5 pass against local Postgres.
- `bun test` — **65 pass, 0 fail** (9 files, 310 expect calls).
- `bun run typecheck` — pass.
- `bun run lint` — pass.
- `bun run build` — pass (`/api/investigations/[id]/analysis` present as dynamic route).

Coverage includes: equivalent messages sharing fingerprints, different messages/levels differing, missing/empty messages, stack handling, empty investigation, missing/invalid timestamps rejected by parser, high-volume recurring errors (1000 events), normal vs abnormal spike distributions, timeline ordering, workspace/investigation isolation, and active-upload-only staging exclusion.

## Remaining limitations / follow-ups

- Events ingested before Day 3 have `fingerprint = NULL` and are omitted from error groups/recurring timeline entries until re-uploaded or backfilled.
- Error grouping is computed on every request (no materialized rollups); acceptable for 10 MB MVP uploads but not optimized for huge datasets.
- `error_groups` table and `investigation_runs` remain unused; `error_groups` was deliberately not maintained during ingestion to avoid stale cross-generation rollups.
- Fingerprinting heuristics cover common variable tokens; arbitrary quoted free text is not normalized. Only `ERROR`/`FATAL` are grouped; `WARN` is not.
- Spike thresholds are fixed defaults with function-level overrides only; no env/UI configuration. Analysis is active-upload-only.
- No route-handler/UI integration tests yet (service-level DB tests cover isolation); rename UI and dynamic max-upload copy remain previous-day gaps.
- Day 4 was not started per instructions.

## Next recommended task

Await user review of Day 3. Do not start Day 4 until instructed.
