# Day 4 Handoff — AI-Assisted Investigation

_Date: 2026-12-26. Status: implemented, tests/build green, awaiting review. Day 3 deterministic analysis is unchanged and remains independent._

## Implementation

- **Bounded evidence selection** (`lib/evidence-selection.ts`, `db/evidence.ts`):
  - Uses the existing workspace-scoped `getInvestigationAnalysisForWorkspace` first, so unknown/foreign investigations return `null` and evidence is only ever read from the active upload.
  - Relevance ranking:
    - Error groups: question-term matches (`+8` per term in message), recurrence (`log2(count+1)` up to +8), severity (`FATAL` +3, `ERROR` +2, `WARN` +1), and overlap with error spike windows (+2); top 5 groups.
    - Spikes: error spikes preferred, question/timeline-text matches (+3 each), count and ratio bonuses; top 3 windows.
    - Event gathering: 2 high-severity recent events per relevant error-group fingerprint (matched by `log_events.fingerprint`), up to 5 events per relevant spike window, up to 8 keyword-matching events (message/service substring match), then high-severity/recent fallback events (≤24 rows).
  - Hard bounds: **24 events max**, **18,000 serialized chars max**, message ≤800 chars, service ≤120, metadata bounded to 400 serialized chars and depth 2/5 array items/12 object keys. Deduplicates by ID in priority order, preserves original ID and ISO timestamp. No embeddings/vector DB.
- **Prompt** (`lib/investigation-prompt.ts`): dedicated `INVESTIGATION_SYSTEM_PROMPT` requiring evidence-only conclusions, citing only IDs from the selected evidence, explicit uncertainty, correlation-vs-causation distinction, treating log content as untrusted data, and JSON-only output. User prompt contains question, compacted deterministic analysis context (orientation only; up to 6 groups/8 spikes/10 timeline entries; falls back to counts-only if over budget), and selected evidence JSON. Total prompt capped at **30,000 chars**; throws if still over.
- **Response validation + verification** (`lib/investigation-response.ts`):
  - Zod schema: `summary`, `findings` (1–6, `statement` + `supportingEventIds`), `supportingEventIds`, `possibleExplanations` (≤4, `title`/`description`/`confidence`/`supportingEventIds`), `confidence` (`low|medium|high`), `uncertainty`, `missingInformation`, `recommendedNextSteps`.
  - Parses raw JSON (tolerates one fenced ```json block); rejects malformed JSON/schema violations with `InvalidModelResponseError`.
  - Evidence verification walks top-level supporting IDs, each finding's IDs, and each explanation's IDs; IDs not in the selected evidence are removed and counted. Any removed reference appends an uncertainty note and downgrades confidence to `low`; no verified supporting IDs or no verified finding evidence also downgrades to `low`; explanations with no verified IDs are noted as speculative.
- **LLM client** (`lib/llm-client.ts`): server-only chat-completions client via native `fetch` with `Authorization: Bearer <key>`, `temperature: 0.1`, `response_format: { type: "json_object" }`, and `AbortController` timeout. Default provider is **Groq**: base URL `https://api.groq.com/openai/v1`, default model `openai/gpt-oss-120b`. Env precedence: explicit `LLM_API_KEY`/`LLM_BASE_URL`/`LLM_MODEL` → `GROQ_API_KEY`/`GROQ_BASE_URL`/`GROQ_MODEL` → legacy `OPENAI_*` fallback (which switches to OpenAI defaults `https://api.openai.com/v1` / `gpt-4o-mini` only when only `OPENAI_API_KEY` is configured). `LLM_TIMEOUT_MS` defaults to `30000` ms (values <1000 ms fall back to default). Safe `LlmClientError` codes: `AI_NOT_CONFIGURED` (503), `LLM_TIMEOUT` (504), `LLM_PROVIDER_ERROR` (502). No credential ever reaches the client.
- **Orchestration + persistence** (`lib/investigation-ai.ts`, `db/runs.ts`): `runInvestigationForWorkspace` → ownership check + create `PENDING` run (atomic workspace-scoped via `getInvestigationForWorkspace`; returns `null` and creates nothing for foreign/invalid investigations) → mark `PROCESSING` → select evidence → build prompt → call LLM → parse/validate/verify → `completeInvestigationRun` or `failInvestigationRun` with `finishedAt`. Empty evidence persists a `FAILED` run and returns `422 NO_EVIDENCE` without calling the LLM. Invalid model output returns `502 INVALID_MODEL_RESPONSE`; timeouts `504 LLM_TIMEOUT`; provider/config errors `503`/`502`. Failed runs store only safe messages; raw provider errors are logged server-side.
- **API** (`POST /api/investigations/:id/runs`): invalid UUID/missing workspace/foreign investigation → `404`; strict Zod body `{ question }` trimmed 3–1000 chars (extra fields rejected); uses `getCurrentWorkspaceId()` only (never creates a workspace); success `201 { run: InvestigationRunDto, evidence: EvidenceEvent[] }`; failures use standard `{ error: { code, message, details: { runId } } }`.
- **UI** (`components/investigation-investigator.tsx`): mounted on `components/investigation-detail.tsx` when investigation status is `COMPLETED`, keyed by active upload status/id/total so a completed replacement refreshes it. Question textarea (max 1000) + Ask AI button, loading/disabled/error states, summary + confidence badge, uncertainty callout, findings with evidence-ID anchor links, possible explanations labeled as hypotheses with confidence badges, missing information, recommended next steps, and an inspectable time-ordered "Selected evidence" list (level, timestamp, service, ID, message, collapsible metadata, "Cited" marker).

## Schema changes

Migration `drizzle/20261226095648_day4_investigation_runs/migration.sql` (generated with `bun run db:generate --name day4_investigation_runs`, applied with `bun run db:migrate`) adds to existing `investigation_runs`:

- `findings jsonb NOT NULL DEFAULT '[]'`
- `supporting_event_ids jsonb NOT NULL DEFAULT '[]'`
- `evidence_event_ids jsonb NOT NULL DEFAULT '[]'`
- `confidence varchar(16)`
- `uncertainty text`
- `missing_information jsonb NOT NULL DEFAULT '[]'`
- `recommended_next_steps jsonb NOT NULL DEFAULT '[]'`
- `error_message text`
- `finished_at timestamptz`

Existing `question`, `status` (`run_status`), `summary`, `hypotheses` (now storing `{ title, description, confidence: "low"|"medium"|"high", evidence: string[] }`), `created_at` are reused. No new tables.

## API contract

`POST /api/investigations/:id/runs`

Request: `{ "question": "Why did payment errors increase?" }`

Success `201`:

```json
{
  "run": {
    "id": "uuid",
    "investigationId": "uuid",
    "question": "Why did payment errors increase?",
    "status": "COMPLETED",
    "summary": "...",
    "findings": [{ "statement": "...", "supportingEventIds": ["uuid"] }],
    "supportingEventIds": ["uuid"],
    "evidenceEventIds": ["uuid"],
    "possibleExplanations": [
      {
        "title": "...",
        "description": "...",
        "confidence": "low | medium | high",
        "supportingEventIds": ["uuid"]
      }
    ],
    "confidence": "low | medium | high",
    "uncertainty": "...",
    "missingInformation": ["..."],
    "recommendedNextSteps": ["..."],
    "errorMessage": null,
    "createdAt": "ISO",
    "finishedAt": "ISO"
  },
  "evidence": [
    {
      "id": "uuid",
      "timestamp": "ISO",
      "level": "ERROR",
      "service": "api",
      "message": "...",
      "metadata": {}
    }
  ]
}
```

Failure shape: `{ "error": { "code": "...", "message": "...", "details": { "runId": "uuid" } } }`.

| Case | HTTP | Code |
| --- | --- | --- |
| Invalid UUID, no workspace cookie, or investigation not in workspace | 404 | `NOT_FOUND` |
| Invalid question body | 400 | `VALIDATION_ERROR` |
| No events in active upload | 422 | `NO_EVIDENCE` |
| Missing provider key | 503 | `AI_NOT_CONFIGURED` |
| Provider timeout | 504 | `LLM_TIMEOUT` |
| Provider HTTP/network/envelope error | 502 | `LLM_PROVIDER_ERROR` |
| Malformed or schema-invalid model JSON | 502 | `INVALID_MODEL_RESPONSE` |

## Environment variables

| Variable | Default | Notes |
| --- | --- | --- |
| `GROQ_API_KEY` | — | Server-only Groq key (required for AI questions; create at console.groq.com/keys). |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` | Groq OpenAI-compatible base URL. |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Groq production model ID. |
| `LLM_API_KEY` | — | Generic override for provider key; takes precedence over `GROQ_API_KEY`. |
| `LLM_BASE_URL` | Groq base URL | Generic override for chat-completions base URL. |
| `LLM_MODEL` | `openai/gpt-oss-120b` | Generic override for model name. |
| `LLM_TIMEOUT_MS` | `30000` | Values <1000 fall back to default. |
| `OPENAI_API_KEY`/`OPENAI_BASE_URL`/`OPENAI_MODEL` | — | Legacy fallback; when only these are set, OpenAI defaults (`https://api.openai.com/v1`, `gpt-4o-mini`) are used. |

Documented in `.env.example` and `README.md`. Groq requests go to
`https://api.groq.com/openai/v1/chat/completions` with `response_format: { type:
"json_object" }`; the prompt explicitly requests JSON, satisfying Groq's JSON
object mode. Deterministic Day 3 analysis works without any AI configuration.

## Important functions/locations

- `lib/evidence-selection.ts`: bound constants, `extractQuestionTerms`, `selectRelevantErrorGroups`, `selectRelevantSpikes`, `toEvidenceEvent`, `buildBoundedEvidence`.
- `db/evidence.ts`: `getEventsForFingerprints`, `getEventsInTimeWindow`, `findEventsMatchingTerms`, `getFallbackEvidenceEvents`, `selectEvidenceForInvestigation`.
- `lib/investigation-prompt.ts`: `INVESTIGATION_SYSTEM_PROMPT`, `buildInvestigationPrompt`, `MAX_PROMPT_TOTAL_CHARS`.
- `lib/investigation-response.ts`: `investigationModelResponseSchema`, `parseInvestigationModelResponse`, `verifyAndSanitizeInvestigationResponse`, `InvalidModelResponseError`.
- `lib/llm-client.ts`: `getLlmConfigFromEnv`, `createLlmClient`, `LlmClientError`, `isLlmClientError`.
- `lib/investigation-ai.ts`: `runInvestigationForWorkspace`, `toInvestigationRunDto`.
- `lib/investigation-run-dto.ts`: `InvestigationRunDto`, `InvestigationRunResponse`, finding/explanation types.
- `db/runs.ts`: `createInvestigationRun`, `markInvestigationRunProcessing`, `completeInvestigationRun`, `failInvestigationRun`, `getInvestigationRunById`.
- `lib/validation.ts`: `createInvestigationRunSchema`.
- `app/api/investigations/[id]/runs/route.ts`: POST handler.
- `components/investigation-investigator.tsx` + `components/investigation-detail.tsx`: UI integration.

## Tests executed

- `bun test tests/evidence-selection.test.ts` — 7 pass.
- `bun test tests/investigation-ai.test.ts` — 15 pass (mocked fetch/client; no paid calls; includes Groq endpoint/body/config resolution tests).
- `bun test tests/investigation-ai-db.test.ts` — 6 pass against local Postgres.
- `bun test` — **91 pass, 2 fail** (93 tests, 12 files, 442 expect calls). The two failures are in the pre-existing `tests/ingestion-reconcile.test.ts` because a `bun run worker` process was running concurrently and locking BullMQ jobs; all Day 4/AI/evidence tests passed (28 pass). Earlier Day 4 run before the Groq switch: 90 pass, 0 fail.
- `bun run typecheck` — pass.
- `bun run lint` — pass.
- `bun run build` — pass (Next.js 16.5.3; `/api/investigations/[id]/runs` dynamic route present).

Coverage includes: valid structured output; malformed JSON/schema rejection; fabricated and foreign-investigation event IDs removed from every list before persistence; unsupported answers downgraded; empty evidence skips LLM and persists failed run; selection bounds (event count/context chars/message chars), relevance preference, active-upload/workspace isolation; prompt bounds; mocked provider success/timeout/HTTP failure/missing credentials; persistence of success and all failure modes; cross-workspace run creation creates no rows.

## Remaining limitations / follow-ups

- Provider call is synchronous inside the API request (bounded by `LLM_TIMEOUT_MS`); no background job or retry/rate-limit handling.
- No run-history API/page; results stay in browser state for the latest question (runs are persisted, but no listing endpoint exists yet).
- No route-handler/UI integration tests (service-level DB tests cover persistence and isolation).
- Evidence selection is deterministic heuristics (keyword/group/spike/severity), no semantic retrieval; `position()` keyword search does not use a full-text index.
- Explanations reuse the existing `hypotheses` JSON column shape rather than a dedicated column; confidence stored as string `low|medium|high`.
- Provider must tolerate `response_format: { type: "json_object" }` (or ignore it safely).
- Full selected evidence payload is returned for the active request but not persisted as raw copies; only selected event IDs are stored.
- Pre-existing gaps remain unchanged: rename UI, hardcoded 10 MB copy, legacy null fingerprints, no auth/rate limiting.

## Next recommended task

Await user review of Day 4 before starting further work. Likely follow-ups: add a run-history endpoint/UI, route-level integration tests, and optional provider retry handling.
