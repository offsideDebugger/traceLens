# TraceLens

AI-assisted log investigation platform. Users create investigations inside an
anonymous browser workspace, upload JSONL log files, and follow asynchronous
ingestion through to completion.

## Stack

- **Next.js 16** (App Router, React 19, TypeScript, Tailwind CSS)
- **PostgreSQL** with **Drizzle ORM**
- **Redis + BullMQ** for background log ingestion
- **Zod** for request, log-line, and AI response validation
- **Groq** (OpenAI-compatible API) via native `fetch` for optional AI-assisted investigation
- **Bun** as package manager and test runner

## Getting started

### Prerequisites

- [Bun](https://bun.sh) 1.4+
- Docker Desktop (for PostgreSQL and Redis)

### 1. Install dependencies

```bash
bun install
```

### 2. Configure environment

Copy `.env.example` to `.env` and adjust values if needed:

```bash
cp .env.example .env
```

| Variable                 | Required | Default                                              | Purpose                                        |
| ------------------------ | -------- | ---------------------------------------------------- | ---------------------------------------------- |
| `DATABASE_URL`           | Yes      | –                                                    | PostgreSQL connection string                   |
| `REDIS_URL`              | Yes      | `redis://localhost:6379`                             | Redis connection string for BullMQ             |
| `DATABASE_SSL`           | No       | disabled                                             | `true`/`require` or `false`/`disable`          |
| `MAX_UPLOAD_BYTES`       | No       | `10485760` (10 MB)                                   | Maximum accepted upload size                   |
| `UPLOAD_DIR`             | No       | `.uploads`                                           | Directory for temporary uploaded files         |
| `INGESTION_CONCURRENCY`  | No       | `2`                                                  | Number of jobs the worker processes at once    |
| `INGESTION_BATCH_SIZE`   | No       | `500`                                                | Events inserted per database batch             |
| `GROQ_API_KEY`           | No       | –                                                    | Server-only Groq API key (required for AI questions; get one at console.groq.com/keys) |
| `GROQ_BASE_URL`          | No       | `https://api.groq.com/openai/v1`                     | Groq OpenAI-compatible base URL                |
| `GROQ_MODEL`             | No       | `openai/gpt-oss-120b`                                | Groq model ID                                  |
| `LLM_API_KEY`            | No       | –                                                    | Generic override for the provider key (takes precedence over `GROQ_API_KEY`) |
| `LLM_BASE_URL`           | No       | `https://api.groq.com/openai/v1`                     | Generic override for the chat-completions base URL |
| `LLM_MODEL`              | No       | `openai/gpt-oss-120b`                                | Generic override for the model name            |
| `LLM_TIMEOUT_MS`         | No       | `30000`                                              | AI request timeout in milliseconds (minimum 1000) |

AI-assisted investigation is optional; deterministic Day 3 analysis works without
any AI configuration. Legacy `OPENAI_API_KEY`/`OPENAI_BASE_URL`/`OPENAI_MODEL`
variables are still honoured as a fallback when no Groq/LLM variables are set.

### 3. Start infrastructure and apply migrations

```bash
bun run db:up
bun run db:migrate
```

`bun run db:up` starts PostgreSQL (port 5432) and Redis (port 6379) with Docker
Compose. Stop them with `bun run db:down`.

### 4. Run the app and the worker

Two processes are required — the Next.js server and the BullMQ ingestion worker:

```bash
# Terminal 1: web app (http://localhost:3000)
bun run dev

# Terminal 2: ingestion worker
bun run worker
```

Open [http://localhost:3000](http://localhost:3000), create an investigation,
upload a `.jsonl` / `.ndjson` file, and watch the status update automatically.

### Shared upload directory (API server + worker)

The Next.js server writes uploaded files to `UPLOAD_DIR` and the BullMQ worker
reads them from the same location. Both processes must resolve `UPLOAD_DIR` to
the same underlying filesystem path:

- Locally, run both commands from the repository root so the default `.uploads`
  directory is identical, or set the same absolute `UPLOAD_DIR` for both.
- If you run the API server and worker in separate containers, mount the **same
  named volume** at the **same absolute container path** in both services and
  set `UPLOAD_DIR` to that path. Identical relative directory names inside
  separate containers are not shared storage.
- The worker logs its resolved upload directory on startup so you can compare it
  with the server configuration. If the worker cannot see files written by the
  API, uploads will fail with a missing-file ingestion error.

## JSONL log format

Each line must be a JSON object with at least a valid `timestamp` and a
`message`. Other fields are optional; unknown fields are preserved in
`metadata`.

```json
{"timestamp":"2024-01-15T10:30:00Z","level":"warning","service":"checkout","message":"Payment failed","requestId":"req-123","route":"/checkout","statusCode":502,"metadata":{"region":"eu-west-1"},"userId":"u-42"}
{"timestamp":1705312800,"level":"error","message":"Epoch seconds timestamp"}
```

Normalisation rules:

- `timestamp`: ISO 8601 date/time strings (timezone optional) or epoch seconds /
  milliseconds. Missing or invalid timestamps reject the line — the current time
  is never substituted.
- `level`: case-insensitive; aliases are normalised (`WARNING` → `WARN`,
  `ERR` → `ERROR`, `CRITICAL` → `FATAL`, `NOTICE` → `INFO`, etc.). Numeric
  levels (`10`–`60`) are also supported. Missing level defaults to `INFO`;
  unknown levels reject the line.
- `message`: preserved exactly as provided (required).
- `service`: optional string.
- `requestId`, `route`, `statusCode`, `metadata` and any unknown top-level
  fields are stored in the event's `metadata` JSON column.
- Blank lines are skipped. Malformed lines are counted in `malformedLines` and
  skipped. A file with no valid events fails processing with a safe error
  message.

## API overview

All investigation endpoints are scoped to the anonymous workspace stored in the
`trace_lens_workspace` HTTP-only cookie. Unknown visitors receive `404`; the
workspace ID is never read from request bodies or query parameters.

| Method | Endpoint                              | Description                                             |
| ------ | ------------------------------------- | ------------------------------------------------------- |
| `GET`  | `/api/investigations`                 | List the current workspace's investigations            |
| `POST` | `/api/investigations`                 | Create an investigation (`{ "name": "..." }`, no job)  |
| `GET`  | `/api/investigations/:id`             | Investigation details                                   |
| `PATCH`| `/api/investigations/:id`             | Rename an investigation (`{ "name": "..." }`)           |
| `DELETE`| `/api/investigations/:id`            | Delete an investigation and its events                  |
| `GET`  | `/api/investigations/:id/status`      | Ingestion status, counts, filename and failure message  |
| `POST` | `/api/investigations/:id/upload`      | Upload a JSONL file (`multipart/form-data`, field `file`) |
| `GET`  | `/api/investigations/:id/analysis`    | Deterministic error groups, time distribution, spikes, timeline |
| `GET`  | `/api/investigations/:id/events`      | Paginated/filtered events from the active upload (`page`, `pageSize`, `level`, `search`, `from`, `to`) |
| `POST` | `/api/investigations/:id/runs`        | Ask an AI investigation question (`{ "question": "..." }`) and persist the validated run |

Uploads are streamed to temp storage under `UPLOAD_DIR` and enqueued on the
`log-ingestion` BullMQ queue. Each upload is persisted as an upload generation,
and the endpoint returns `202` once the upload is durably claimed. The worker
parses the file in batches, bulk-inserts `log_events` for that generation, then
atomically publishes it as the investigation's active snapshot and deletes the
temp file. A replacement upload never modifies the current snapshot while it is
processing; if it fails, the previously completed events remain active. Only
one upload may be in progress per investigation (a second upload returns `409`).
The status/detail responses include the active snapshot plus a `latestUpload`
summary so failed replacement attempts remain visible.

## Log explorer

Completed investigations include a log explorer backed by
`GET /api/investigations/:id/events`. It reads only the active upload snapshot,
uses database-side pagination (default 25, maximum 100 events per page), and
supports:

- `level`: one level or comma-separated levels (`TRACE`, `DEBUG`, `INFO`, `WARN`,
  `ERROR`, `FATAL`).
- `search`: case-insensitive substring search over messages and service names
  (maximum 200 characters).
- `from` / `to`: inclusive ISO-8601 event-time bounds.
- `page` / `pageSize`: offset pagination, newest events first.

Responses include `items`, `total`, `totalPages`, `hasNextPage`, and
`hasPreviousPage`, so the browser never downloads the entire dataset. Event
rows show timestamp, severity, service, message, event ID, and expandable
metadata. The `(upload_id, level, timestamp)` index supports filtered, ordered
pages; substring search scans only the active upload and is bounded by the MVP
upload size cap.

## AI-assisted investigation

When the active upload has completed, the detail page accepts natural-language
questions. The server selects a bounded evidence set (maximum 24 events and an
18,000-character evidence budget) from the active upload, prioritizing relevant
error groups, spike windows, question keywords, and then severity/recent
fallback. The full log file is never sent to the model.

The default provider is **Groq**'s OpenAI-compatible API. Set `GROQ_API_KEY` in
`.env` (optionally `GROQ_MODEL`, default `openai/gpt-oss-120b`, or
`GROQ_BASE_URL`, default `https://api.groq.com/openai/v1`). Generic `LLM_*`
overrides take precedence. Requests use `response_format: { type: "json_object" }`
and are sent only from the server; the API key is never exposed to the browser.

The model receives a dedicated investigation prompt and must return JSON that is
validated with Zod. Every referenced event ID is checked against the selected
evidence; unknown or cross-investigation IDs are removed and unsupported answers
are downgraded to low confidence with an explicit uncertainty note. Runs and
their structured results/failure reasons are stored in `investigation_runs`.
Failures such as missing configuration, provider errors, timeouts, invalid
model output, or empty evidence are persisted as `FAILED` runs and return safe
API errors. No AI credentials are sent to the client.

## Scripts

| Script               | Description                                  |
| -------------------- | -------------------------------------------- |
| `bun run dev`        | Start the Next.js dev server                 |
| `bun run build`      | Production build                             |
| `bun run start`      | Start the production server                 |
| `bun run worker`     | Start the ingestion worker                   |
| `bun test`           | Run the test suite                           |
| `bun run typecheck`  | TypeScript check                             |
| `bun run lint`       | ESLint                                       |
| `bun run db:up`      | Start PostgreSQL and Redis via Docker        |
| `bun run db:migrate` | Apply Drizzle migrations                     |
| `bun run db:generate`| Generate a migration after schema changes    |
| `bun run db:studio`  | Open Drizzle Studio                          |

## Project layout

- `app/` – pages and route handlers
- `components/` – client UI components
- `db/` – Drizzle schema, connection, and data access
- `lib/` – parser, deterministic analysis, log-event DTOs, evidence selection, AI prompt/validation/provider, storage, queue, ingestion logic, validation, workspace
- `worker/` – BullMQ worker process
- `tests/` – parser, upload, ingestion, upload-generation, analysis, evidence, AI-validation/provider, and workspace isolation tests
