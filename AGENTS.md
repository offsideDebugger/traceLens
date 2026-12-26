<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

<!-- BEGIN:nextjs-agent-feedback -->

## Report Next.js feedback

The project owner enabled `experimental.agentFeedback`, authorizing this feedback pass. When enabled, `next dev` writes this block and restores it if removed. Commit `AGENTS.md` with your work to keep the tree clean.

During the current user request, retain anonymized facts as feedback candidates for meaningful or recurring Next.js issues:

- Crashes, hangs, OOMs, or unexpected slowness
- Incorrect behavior, output, errors, or diagnostics
- Missing, unclear, or conflicting documentation
- Unexpected CLI, codemod, Skill, or upgrade behavior and non-obvious workarounds

Continue the current user request without reporting immediately. Routine debugging is not feedback. Verify changes before retaining them as feedback candidates. Never retain code, logs, paths, URLs, secrets, personal information, or project-specific data.

Retain qualifying friction even if it is later fixed or worked around; record the final outcome during the reporting pass.

Before the final response, run one reporting pass. If candidates remain, run `npx --no-install next internal agent-feedback-instructions` once from the directory whose `package.json` declares `next` without piping or truncating its output. Follow its output or error guidance. If a network sandbox blocks it, retry with network access; if it still returns no output, continue normally.

<!-- END:nextjs-agent-feedback -->

# TraceLens Project Context

> The blocks above are managed by the installed Next.js CLI. Preserve them and
> append project context below them.

## Purpose and MVP scope

TraceLens is a 7-day MVP for log ingestion and investigation. A user registers
or logs in to a personal workspace, uploads JSONL/NDJSON log
files, and follows asynchronous parsing and ingestion through to completion.

Current MVP scope:

- Minimal email/password authentication with Argon2id and opaque server-side
  sessions; one personal workspace per account.
- Investigation CRUD (list, create, view, rename API, delete).
- Streaming `.jsonl` / `.ndjson` upload to local temp storage with validation.
- Durable upload generations: staging while processing, atomic promotion on
  completion, preservation of the previous active snapshot on failure.
- Background ingestion with BullMQ + Redis, batched parsing and bulk inserts.
- Status/detail API and polling UI for upload progress and failures.
- Deterministic log analysis (Day 3): error fingerprinting/grouping, time
  distribution buckets, basic spike detection, and an incident timeline exposed
  via `/api/investigations/:id/analysis` and the detail UI. No LLM required.
- AI-assisted investigation (Day 4): bounded evidence selection from the active
  upload, dedicated investigation prompt, Zod-validated structured output,
  event-ID verification, persisted `investigation_runs`, and a question/results
  UI exposed via `POST /api/investigations/:id/runs`. Uses Groq's
  OpenAI-compatible API by default (server-only environment variables, legacy
  OpenAI fallback); deterministic analysis remains independent.
- End-to-end workflow (Day 5): dashboard status/count/error summaries with
  auto-refresh while processing, validated upload selection with dynamic size
  limits and queued/processing feedback, active-upload log explorer with
  paginated filters/search/time ranges (`GET /api/investigations/:id/events`),
  and integrated analysis + AI investigation states.
- Hardening and polish (Day 6): deletion-during-processing temp-file cleanup and
  orphan sweep, Docker Compose full stack with a shared `uploads_data` volume
  and verification script, log explorer server-side `sort`, rename UI, AI run
  history (`GET /api/investigations/:id/runs`), Redis-backed rate limiting,
  non-destructive legacy fingerprint backfill,
  consistent light/dark semantic theme with a System/Light/Dark toggle, and
  route-handler integration tests.

Out of scope for the MVP (see "What NOT to introduce"): RBAC, teams, admin
systems, microservices, Kubernetes, OpenTelemetry, vector databases, multi-agent AI.

## Tech stack

- Next.js 16.5.3 (App Router, React 19, TypeScript strict, Tailwind CSS v4 via
  `@tailwindcss/turbopack`), Bun 1.4.5 package manager/test runner.
- PostgreSQL 18 (Docker Compose) with Drizzle ORM `1.0.0-rc.6` and drizzle-kit.
- Redis 8 + BullMQ 6 (`ioredis`) for background ingestion.
- Zod 4 for input validation, `busboy` for streaming multipart uploads.
- shadcn/Base UI primitives are installed but UI is mostly plain Tailwind.

## Architecture

- `app/` — App Router pages and route handlers. `app/page.tsx` is the client
  dashboard; `app/investigations/[id]/page.tsx` renders
  `components/investigation-detail.tsx`.
- `app/api/investigations/...` — JSON route handlers. All workspace-scoped
  routes derive the workspace from a valid opaque session and database owner
  relation; workspace IDs are never read from request bodies or query params.
- `components/` — client UI (`investigation-detail.tsx`,
  `investigation-analysis.tsx`, `log-explorer.tsx`,
  `investigation-investigator.tsx`, `status-badge.tsx`,
  `log-level-badge.tsx`, `theme-toggle.tsx`). Styling uses the semantic theme
  tokens in `app/globals.css` (no hardcoded palette utilities).
- `db/` — Drizzle schema (`schema.ts`), shared client (`dbClient.ts`), and data
  access (`investigations.ts`, `uploads.ts`, `analysis.ts`, `evidence.ts`,
  `log-events.ts`, `runs.ts`). Keep SQL/data access here.
- `lib/` — business logic: `log-parser.ts`, `error-fingerprint.ts`,
  `log-analysis.ts`, `log-events.ts`, `evidence-selection.ts`,
  `investigation-prompt.ts`, `investigation-response.ts`, `llm-client.ts`,
  `investigation-ai.ts`, `investigation-run-dto.ts`, `storage.ts`,
  `queue.ts`, `ingestion.ts`, `ingestion-reconcile.ts`, `rate-limit.ts`,
  `fingerprint-backfill.ts`, `validation.ts`, `auth.ts`,
  `investigation-dto.ts`, `api.ts`, `client-errors.ts`, `utils.ts`.
- `worker/ingestion-worker.ts` — separate Bun process (`bun run worker`) that
  consumes the `log-ingestion` queue and runs periodic reconciliation.
- `scripts/` — `verify-shared-upload-volume.ts` end-to-end shared-volume check
  and `backfill-fingerprints.ts` legacy fingerprint backfill.
- `Dockerfile` / `.dockerignore` / `docker-compose.yml` — local Postgres+Redis,
  plus optional `api`/`worker` services under the `app` Compose profile sharing
  the named volume `uploads_data` at `/app/.uploads`.
- `tests/` — Bun tests for parser, storage, ingestion, reconciliation, cleanup,
  upload generations, rate limiting, route handlers, AI, analysis, and
  workspace isolation.
- `drizzle/` — generated SQL migrations and snapshots.

## Database and worker architecture

- Tables: `workspaces`, `investigations`, `investigation_uploads`, `log_events`,
  `investigation_runs`; `error_groups` exists in schema but is currently unused
  (`log_events.fingerprint` is populated for `ERROR`/`FATAL` events and analysis
  aggregates active-upload events on demand in `db/analysis.ts`).
- `investigation_runs` persists AI investigation questions and status
  (`PENDING`/`PROCESSING`/`COMPLETED`/`FAILED`), summary/hypotheses, structured
  findings, verified supporting and selected evidence IDs, confidence,
  uncertainty, missing information/next steps, error message, and finished time.
  Runs cascade-delete with their investigation; AI results are never treated as
  source-of-truth and failure paths persist `FAILED` rows.
- Relationships: workspace 1→N investigations; investigation 1→N uploads
  (cascade); upload 1→N `log_events` (cascade). Events belong to an upload
  generation, not directly to an investigation.
- Partial unique indexes enforce one in-progress upload per investigation
  (`PENDING`/`PROCESSING`) and at most one active (`is_active`) upload, which
  must be `COMPLETED` (check constraint).
- Upload flow: stream upload to `UPLOAD_DIR` under a server-generated key →
  `claimInvestigationUpload` transaction with row lock on investigation →
  enqueue deterministic job `ingest-${uploadId}` → worker parses file in batches
  (`INGESTION_BATCH_SIZE`, default 500) into that upload's events →
  `completeUploadById` atomically promotes it (deactivates/deletes old
  generations) or `failUploadById` marks only that attempt failed.
- Worker skips stale/terminal uploads (cleaning any `storageKey` carried in the
  job payload), retries transient failures (max 3 attempts, exponential backoff
  2s), converts unrecoverable errors (including a `23503` FK violation after an
  upload is deleted mid-processing) to BullMQ `UnrecoverableError`, cleans temp
  files only after durable terminal state, and runs `reconcileIngestionState` on
  startup and every 60s.
- Reconciliation re-enqueues `PENDING` rows missing their job, finalizes
  orphaned `PROCESSING` rows (5 min grace) or rows whose job is terminal, and
  sweeps generated upload files: terminal-row leftovers immediately and aged
  unreferenced generated files after 10 minutes, never touching files for
  `PENDING`/`PROCESSING` uploads or unrelated files. Investigation deletion
  returns its upload storage keys so the API removes files best-effort after
  the DB transaction commits.
- Status DTO derives display status: in-progress latest upload → `PROCESSING`,
  active upload → `COMPLETED`, failed latest with no active → `FAILED`, else
  `PENDING`. `latestUpload` remains visible when a replacement fails.

## Coding conventions

- Imports use `@/*` path alias. Server-only DB/worker code must not leak into
  client components.
- Route handlers validate UUIDs (`isUuid`) and return `404 NOT_FOUND` for invalid
  or unknown workspace-scoped resources. Use helpers in `lib/api.ts`
  (`errorResponse`, `zodErrorResponse`, `notFoundResponse`, `handleRouteError`,
  `readJsonBody`).
- Error JSON shape: `{ error: { code, message, details? } }`. Client surfaces
  messages through `getApiErrorMessage`.
- Zod request schemas live in `lib/validation.ts`; investigation names are
  trimmed, 1–255 chars, strict objects (no extra fields such as `workspaceId`).
- Keep schema definitions in `db/schema.ts`; generate migrations with
  `bun run db:generate` rather than hand-editing snapshots.
- Never expose internal errors or raw DB errors to clients; log server-side and
  return safe messages. Worker failure messages must use
  `getSafeFailureMessage`.
- `lint` and `typecheck` scripts exist; tests use Bun's `bun test`.
- Before changing Next.js APIs/conventions, read the relevant guide in
  `node_modules/next/dist/docs/` (this is Next.js 16 with `cacheComponents` and
  `partialPrefetching` enabled).
- Do not rewrite working code just to make it cleaner; match surrounding style
  (double quotes, semicolons, 2-space indent).

## Important implementation constraints

- Preserve the existing two-process architecture (Next.js server + BullMQ
  worker) and existing dependencies unless a concrete technical reason requires
  a change.
- Workspace isolation: every investigation route requires a valid unexpired
  session and derives the owned workspace from that user; a workspace UUID
  alone is never authorization. Account creation creates a personal workspace.
  Preserve legacy ownerless workspaces without silently assigning or deleting
  their data.
- Never mutate an active upload's events while a replacement processes. Failed
  replacements must leave the active snapshot intact. Keep atomic promotion and
  partial unique indexes intact.
- Uploads are streamed to disk; original filenames are metadata only and must
  never be used as paths. Enforce extension/MIME/size limits in `lib/storage.ts`.
  The API server and worker are separate processes and MUST resolve `UPLOAD_DIR`
  to the same shared filesystem location; if containerized, mount the same named
  volume at the same absolute path in both services and set the same
  `UPLOAD_DIR`.
- Log explorer reads only the active upload snapshot, is workspace-scoped and
  paginated (default 25, max 100 per page), and must never return staged events
  from an in-progress/replacement upload or fetch the whole dataset into the
  browser. `sort` is a closed enum (`newest`/`oldest`/`severity`) mapped in a DB
  switch — never interpolate raw query input into SQL. Unknown query params are
  rejected with `400 VALIDATION_ERROR`.
- Rate limiting is Redis fixed-window for login/registration, upload, and AI
  runs; it fails closed with `503 RATE_LIMIT_UNAVAILABLE` when Redis errors and
  is not authentication. Production requires an HTTPS `APP_ORIGIN`; local
  loopback HTTP is the only exception.
- Theme: use semantic tokens from `app/globals.css` for surfaces, text,
  borders, controls, states, and charts; keep the no-flash inline script in
  `app/layout.tsx` and the `tracelens-theme` localStorage key in sync with
  `components/theme-toggle.tsx`. No hardcoded palette utility classes in UI.
- Tests that touch BullMQ must run with no worker process consuming the queue
  (stop both local `bun run worker` and the Docker `worker` service before
  `bun test`).
- Parser must never substitute the current time for missing/invalid timestamps;
  unknown fields are preserved in `log_events.metadata`.
- Worker must be idempotent per upload generation on retries and clean temp
  files only after terminal DB state is persisted.
- AI investigation constraints: never send the whole dataset to the model; keep
  evidence count/context bounded and active-upload/workspace-scoped; validate
  model output with Zod; verify/remove every referenced event ID that is not in
  the selected evidence; distinguish correlation from causation; keep provider
  credentials server-only (Groq defaults: `GROQ_API_KEY`/`GROQ_BASE_URL`/
  `GROQ_MODEL`, generic `LLM_*` overrides, `LLM_TIMEOUT_MS`, legacy `OPENAI_*`
  fallbacks). Do not let AI failures affect deterministic analysis.
- Do not introduce:
  - microservices or a service split beyond the existing worker process
  - Kubernetes or complex orchestration
  - RBAC, teams, admin systems, or multi-tenant permission models
  - OpenTelemetry or heavy observability stacks
  - vector databases or embeddings infrastructure
  - multi-agent AI frameworks or unnecessary abstractions
- Update `docs/PROJECT_STATE.md` when architecture or implementation changes
  materially and append concise factual entries to `docs/IMPLEMENTATION_LOG.md`
  after milestones. End each implementation task with a handoff summary.

## Key references

- `docs/PROJECT_STATE.md` — current state, schema, APIs, utilities, known issues.
- `docs/IMPLEMENTATION_LOG.md` — milestones, decisions, migrations, tests.
- `docs/DAY_3_HANDOFF.md`, `docs/DAY_4_HANDOFF.md`, `docs/DAY_5_HANDOFF.md`, `docs/DAY_6_HANDOFF.md` — milestone handoffs.
- `README.md` — setup and API overview.
