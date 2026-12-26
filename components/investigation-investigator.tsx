"use client";

import { useState, type SyntheticEvent } from "react";
import { getApiErrorMessage } from "@/lib/client-errors";
import type { EvidenceEvent } from "@/lib/evidence-selection";
import type {
  InvestigationRunResponse,
  InvestigationRunDto,
} from "@/lib/investigation-run-dto";
import type { RunConfidence } from "@/lib/investigation-response";
import type { LogLevel } from "@/lib/log-parser";

const QUESTION_MAX_LENGTH = 1000;

const LEVEL_STYLES: Record<LogLevel, string> = {
  TRACE: "bg-zinc-100 text-zinc-600 border-zinc-200",
  DEBUG: "bg-zinc-100 text-zinc-600 border-zinc-200",
  INFO: "bg-sky-50 text-sky-700 border-sky-200",
  WARN: "bg-amber-50 text-amber-700 border-amber-200",
  ERROR: "bg-red-50 text-red-700 border-red-200",
  FATAL: "bg-red-100 text-red-800 border-red-300",
};

const CONFIDENCE_STYLES: Record<RunConfidence, string> = {
  low: "border-amber-200 bg-amber-50 text-amber-800",
  medium: "border-sky-200 bg-sky-50 text-sky-700",
  high: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

const CONFIDENCE_LABELS: Record<RunConfidence, string> = {
  low: "Low confidence",
  medium: "Medium confidence",
  high: "High confidence",
};

function LevelBadge({ level }: { level: LogLevel }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-wide ${LEVEL_STYLES[level] ?? LEVEL_STYLES.INFO}`}
    >
      {level}
    </span>
  );
}

function ConfidenceBadge({ confidence }: { confidence: RunConfidence }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${CONFIDENCE_STYLES[confidence]}`}
    >
      {CONFIDENCE_LABELS[confidence]}
    </span>
  );
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown time";
  }
  return date.toLocaleString();
}

function EvidenceLink({
  eventId,
  availableIds,
}: {
  eventId: string;
  availableIds: Set<string>;
}) {
  if (!availableIds.has(eventId)) {
    return (
      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
        {eventId}
      </span>
    );
  }

  return (
    <a
      href={`#evidence-${eventId}`}
      title={eventId}
      className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 hover:border-zinc-400 hover:bg-zinc-100"
    >
      {eventId.slice(0, 8)}…
    </a>
  );
}

function SupportingEventLinks({
  eventIds,
  availableIds,
}: {
  eventIds: string[];
  availableIds: Set<string>;
}) {
  if (eventIds.length === 0) {
    return (
      <span className="text-[11px] text-zinc-400">
        No verified supporting event cited.
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="text-[11px] text-zinc-400">Evidence:</span>
      {eventIds.map((eventId) => (
        <EvidenceLink
          key={eventId}
          eventId={eventId}
          availableIds={availableIds}
        />
      ))}
    </span>
  );
}

function EvidenceList({
  evidence,
  citedIds,
}: {
  evidence: EvidenceEvent[];
  citedIds: Set<string>;
}) {
  const ordered = [...evidence].sort(
    (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
  );

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900">
            Selected evidence
          </h3>
          <p className="mt-1 text-xs text-zinc-500">
            Bounded evidence sent to the model. Only cited IDs are referenced in
            findings.
          </p>
        </div>
        <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-xs text-zinc-600">
          {evidence.length} {evidence.length === 1 ? "event" : "events"}
        </span>
      </div>

      <ul className="mt-4 space-y-3">
        {ordered.map((item) => {
          const isCited = citedIds.has(item.id);
          return (
            <li
              key={item.id}
              id={`evidence-${item.id}`}
              className={`scroll-mt-6 rounded-lg border p-3 ${
                isCited
                  ? "border-zinc-300 bg-zinc-50"
                  : "border-zinc-100 bg-white"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <LevelBadge level={item.level} />
                {isCited ? (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-700">
                    Cited
                  </span>
                ) : null}
                <span className="text-xs text-zinc-500">
                  {formatDateTime(item.timestamp)}
                </span>
                {item.service ? (
                  <span className="text-xs text-zinc-500">
                    · service {item.service}
                  </span>
                ) : null}
                <span className="ml-auto font-mono text-[11px] text-zinc-400">
                  {item.id}
                </span>
              </div>
              <p className="mt-2 break-words whitespace-pre-wrap text-sm text-zinc-800">
                {item.message || "(empty message)"}
              </p>
              {Object.keys(item.metadata).length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-800">
                    Metadata
                  </summary>
                  <pre className="mt-2 max-h-48 overflow-auto rounded bg-zinc-900 p-2 text-[11px] text-zinc-100">
                    {JSON.stringify(item.metadata, null, 2)}
                  </pre>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RunResult({
  run,
  evidence,
}: {
  run: InvestigationRunDto;
  evidence: EvidenceEvent[];
}) {
  const availableIds = new Set(evidence.map((item) => item.id));
  const citedIds = new Set(run.supportingEventIds);
  const confidence = run.confidence ?? "low";

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-900">Answer</h3>
            <p className="mt-1 break-words text-xs text-zinc-500">
              Asked: {run.question}
            </p>
          </div>
          <ConfidenceBadge confidence={confidence} />
        </div>

        <p className="mt-3 break-words whitespace-pre-wrap text-sm text-zinc-800">
          {run.summary ?? "No summary was returned."}
        </p>

        {run.uncertainty ? (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <p className="font-medium">Uncertainty</p>
            <p className="mt-1 whitespace-pre-wrap">{run.uncertainty}</p>
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <h3 className="text-sm font-semibold text-zinc-900">Findings</h3>
        {run.findings.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">No findings were returned.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {run.findings.map((finding, index) => (
              <li
                key={`${index}-${finding.statement}`}
                className="rounded-lg border border-zinc-100 bg-zinc-50/60 p-3"
              >
                <p className="break-words text-sm text-zinc-800">
                  {finding.statement}
                </p>
                <div className="mt-2">
                  <SupportingEventLinks
                    eventIds={finding.supportingEventIds}
                    availableIds={availableIds}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {run.possibleExplanations.length > 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-zinc-900">
            Possible explanations
          </h3>
          <p className="mt-1 text-xs text-zinc-500">
            These are hypotheses, not confirmed causes.
          </p>
          <ul className="mt-3 space-y-3">
            {run.possibleExplanations.map((explanation, index) => (
              <li
                key={`${index}-${explanation.title}`}
                className="rounded-lg border border-zinc-100 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-zinc-900">
                    {explanation.title}
                  </p>
                  <ConfidenceBadge confidence={explanation.confidence} />
                </div>
                <p className="mt-1 break-words text-sm text-zinc-700">
                  {explanation.description}
                </p>
                <div className="mt-2">
                  <SupportingEventLinks
                    eventIds={explanation.supportingEventIds}
                    availableIds={availableIds}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {run.missingInformation.length > 0 ||
      run.recommendedNextSteps.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {run.missingInformation.length > 0 ? (
            <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-zinc-900">
                Missing information
              </h3>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-zinc-700">
                {run.missingInformation.map((item, index) => (
                  <li key={`${index}-${item}`} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {run.recommendedNextSteps.length > 0 ? (
            <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-zinc-900">
                Recommended next steps
              </h3>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-zinc-700">
                {run.recommendedNextSteps.map((item, index) => (
                  <li key={`${index}-${item}`} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      <EvidenceList evidence={evidence} citedIds={citedIds} />
    </div>
  );
}

export function InvestigationInvestigator({
  investigationId,
}: {
  investigationId: string;
}) {
  const [question, setQuestion] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InvestigationRunResponse | null>(null);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitting) {
      return;
    }

    const trimmed = question.trim();

    if (trimmed.length < 3) {
      setError("Ask a question with at least 3 characters.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setResult(null);

    try {
      const response = await fetch(
        `/api/investigations/${investigationId}/runs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: trimmed }),
        }
      );
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        setError(
          getApiErrorMessage(
            payload,
            "Could not complete the AI investigation. Please try again."
          )
        );
        return;
      }

      setResult(payload as InvestigationRunResponse);
    } catch {
      setError(
        "Could not complete the AI investigation. Check your connection and try again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="mb-6 space-y-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-zinc-900">
          AI-assisted investigation
        </h2>
        <p className="mt-1 text-xs text-zinc-500">
          Ask a question about the active upload. Only a bounded set of relevant
          events is sent to the configured AI provider; deterministic analysis
          above remains independent. Conclusions should be checked against the
          cited evidence.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          <label htmlFor="investigation-question" className="sr-only">
            Question about this investigation
          </label>
          <textarea
            id="investigation-question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            maxLength={QUESTION_MAX_LENGTH}
            rows={2}
            disabled={submitting}
            placeholder="e.g. Why did the error rate increase? What errors occurred around the spike?"
            className="block w-full resize-y rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-zinc-50 disabled:opacity-70"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-zinc-400">
              {question.trim().length}/{QUESTION_MAX_LENGTH} characters
            </p>
            <button
              type="submit"
              disabled={submitting || question.trim().length < 3}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? "Investigating..." : "Ask AI"}
            </button>
          </div>
        </form>

        {submitting ? (
          <p className="mt-3 text-xs text-zinc-500" aria-live="polite">
            Selecting relevant evidence and asking the model...
          </p>
        ) : null}

        {error ? (
          <p
            className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            role="alert"
          >
            {error}
          </p>
        ) : null}
      </div>

      {result ? <RunResult run={result.run} evidence={result.evidence} /> : null}
    </section>
  );
}
