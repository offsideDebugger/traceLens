"use client";

import {
  useCallback,
  useEffect,
  useState,
  type SyntheticEvent,
} from "react";
import { LogLevelBadge } from "@/components/log-level-badge";
import { StatusBadge } from "@/components/status-badge";
import { getApiErrorMessage } from "@/lib/client-errors";
import type { EvidenceEvent } from "@/lib/evidence-selection";
import type {
  InvestigationRunResponse,
  InvestigationRunDto,
} from "@/lib/investigation-run-dto";
import type { RunConfidence } from "@/lib/investigation-response";

const QUESTION_MAX_LENGTH = 1000;

const CONFIDENCE_STYLES: Record<RunConfidence, string> = {
  low: "border-warning-border bg-warning-bg text-warning-fg",
  medium: "border-info-border bg-info-bg text-info-fg",
  high: "border-success-border bg-success-bg text-success-fg",
};

const CONFIDENCE_LABELS: Record<RunConfidence, string> = {
  low: "Low confidence",
  medium: "Medium confidence",
  high: "High confidence",
};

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
      <span className="rounded border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
        {eventId}
      </span>
    );
  }

  return (
    <a
      href={`#evidence-${eventId}`}
      title={eventId}
      className="rounded border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:border-border-strong hover:bg-muted"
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
      <span className="text-[11px] text-muted-foreground">
        No verified supporting event cited.
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="text-[11px] text-muted-foreground">Evidence:</span>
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
    <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            Selected evidence
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Bounded evidence sent to the model. Only cited IDs are referenced in
            findings.
          </p>
        </div>
        <span className="rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-xs text-muted-foreground">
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
                  ? "border-border-strong bg-surface-subtle"
                  : "border-border-subtle bg-card"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <LogLevelBadge level={item.level} />
                {isCited ? (
                  <span className="rounded-full border border-success-border bg-success-bg px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-success-fg">
                    Cited
                  </span>
                ) : null}
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(item.timestamp)}
                </span>
                {item.service ? (
                  <span className="text-xs text-muted-foreground">
                    · service {item.service}
                  </span>
                ) : null}
                <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                  {item.id}
                </span>
              </div>
              <p className="mt-2 break-words whitespace-pre-wrap text-sm text-foreground">
                {item.message || "(empty message)"}
              </p>
              {Object.keys(item.metadata).length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                    Metadata
                  </summary>
                  <pre className="mt-2 max-h-48 overflow-auto rounded bg-code p-2 text-[11px] text-code-foreground">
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
  evidence: EvidenceEvent[] | null;
}) {
  const availableIds = new Set((evidence ?? []).map((item) => item.id));
  const citedIds = new Set(run.supportingEventIds);
  const confidence = run.confidence ?? "low";

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">Answer</h3>
            <p className="mt-1 break-words text-xs text-muted-foreground">
              Asked: {run.question}
            </p>
          </div>
          <ConfidenceBadge confidence={confidence} />
        </div>

        {run.status === "FAILED" ? (
          <p
            className="mt-3 rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg"
            role="alert"
          >
            {run.errorMessage ?? "This run failed."}
          </p>
        ) : (
          <p className="mt-3 break-words whitespace-pre-wrap text-sm text-foreground">
            {run.summary ?? "No summary was returned."}
          </p>
        )}

        {run.uncertainty ? (
          <div className="mt-4 rounded-lg border border-warning-border bg-warning-bg p-3 text-xs text-warning-fg">
            <p className="font-medium">Uncertainty</p>
            <p className="mt-1 whitespace-pre-wrap">{run.uncertainty}</p>
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h3 className="text-sm font-semibold text-foreground">Findings</h3>
        {run.findings.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No findings were returned.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {run.findings.map((finding, index) => (
              <li
                key={`${index}-${finding.statement}`}
                className="rounded-lg border border-border-subtle bg-surface-subtle/60 p-3"
              >
                <p className="break-words text-sm text-foreground">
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
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-foreground">
            Possible explanations
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            These are hypotheses, not confirmed causes.
          </p>
          <ul className="mt-3 space-y-3">
            {run.possibleExplanations.map((explanation, index) => (
              <li
                key={`${index}-${explanation.title}`}
                className="rounded-lg border border-border-subtle p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-foreground">
                    {explanation.title}
                  </p>
                  <ConfidenceBadge confidence={explanation.confidence} />
                </div>
                <p className="mt-1 break-words text-sm text-foreground">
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
            <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-foreground">
                Missing information
              </h3>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-foreground">
                {run.missingInformation.map((item, index) => (
                  <li key={`${index}-${item}`} className="break-words">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {run.recommendedNextSteps.length > 0 ? (
            <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-foreground">
                Recommended next steps
              </h3>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-foreground">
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

      {evidence ? (
        <EvidenceList evidence={evidence} citedIds={citedIds} />
      ) : (
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-foreground">
            Selected evidence
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Historical run: the selected evidence payload is not persisted.
            Stored evidence IDs:{" "}
            {run.evidenceEventIds.length > 0
              ? run.evidenceEventIds.join(", ")
              : "none"}
            .
          </p>
        </div>
      )}
    </div>
  );
}

function RunHistory({
  runs,
  loading,
  error,
  selectedRunId,
  onSelect,
  onRetry,
}: {
  runs: InvestigationRunDto[] | null;
  loading: boolean;
  error: string | null;
  selectedRunId: string | null;
  onSelect: (run: InvestigationRunDto) => void;
  onRetry: () => void;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Recent runs</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Persisted questions and stored results for this investigation
            (latest 20).
          </p>
        </div>
        {runs ? (
          <span className="rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-xs text-muted-foreground">
            {runs.length} {runs.length === 1 ? "run" : "runs"}
          </span>
        ) : null}
      </div>

      {loading && !runs ? (
        <p className="mt-3 text-sm text-muted-foreground">Loading run history...</p>
      ) : error && !runs ? (
        <div className="mt-3 rounded-lg border border-danger-border bg-danger-bg p-3 text-sm text-danger-fg">
          <p>{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 rounded-md border border-danger-border bg-card px-3 py-1.5 text-xs font-medium text-danger-fg hover:bg-danger-strong-bg"
          >
            Try again
          </button>
        </div>
      ) : !runs || runs.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-border bg-surface-subtle px-4 py-4 text-sm text-muted-foreground">
          No AI investigation runs recorded yet.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {runs.map((run) => (
            <li key={run.id}>
              <button
                type="button"
                onClick={() => onSelect(run)}
                aria-pressed={selectedRunId === run.id}
                className={`w-full rounded-lg border p-3 text-left transition-colors ${
                  selectedRunId === run.id
                    ? "border-border-strong bg-surface-subtle"
                    : "border-border bg-card hover:border-border-strong hover:bg-surface-subtle"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={run.status} />
                  {run.confidence ? (
                    <ConfidenceBadge confidence={run.confidence} />
                  ) : null}
                  <span className="ml-auto text-xs text-muted-foreground">
                    {formatDateTime(run.createdAt)}
                  </span>
                </div>
                <p className="mt-2 break-words text-sm font-medium text-foreground">
                  {run.question}
                </p>
                <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
                  {run.summary ?? run.errorMessage ?? "No stored result."}
                </p>
              </button>
            </li>
          ))}
        </ul>
      )}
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
  const [selectedHistorical, setSelectedHistorical] =
    useState<InvestigationRunDto | null>(null);
  const [history, setHistory] = useState<InvestigationRunDto[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);

    try {
      const response = await fetch(
        `/api/investigations/${investigationId}/runs`,
        { cache: "no-store" }
      );
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        setHistoryError(
          getApiErrorMessage(payload, "Could not load AI run history.")
        );
        return;
      }

      const data = payload as { runs?: InvestigationRunDto[] };
      setHistory(data.runs ?? []);
    } catch {
      setHistoryError(
        "Could not load AI run history. Check your connection and try again."
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [investigationId]);

  useEffect(() => {
    void Promise.resolve().then(loadHistory);
  }, [loadHistory]);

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
    setSelectedHistorical(null);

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
        void loadHistory();
        return;
      }

      setResult(payload as InvestigationRunResponse);
      void loadHistory();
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
      <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-foreground">
          AI-assisted investigation
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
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
            className="block w-full resize-y rounded-lg border border-border-strong bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-70"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-muted-foreground">
              {question.trim().length}/{QUESTION_MAX_LENGTH} characters
            </p>
            <button
              type="submit"
              disabled={submitting || question.trim().length < 3}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? "Investigating..." : "Ask AI"}
            </button>
          </div>
        </form>

        {submitting ? (
          <p className="mt-3 text-xs text-muted-foreground" aria-live="polite">
            Selecting relevant evidence and asking the model...
          </p>
        ) : null}

        {error ? (
          <p
            className="mt-3 rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg"
            role="alert"
          >
            {error}
          </p>
        ) : null}
      </div>

      {result ? (
        <RunResult run={result.run} evidence={result.evidence} />
      ) : selectedHistorical ? (
        <RunResult run={selectedHistorical} evidence={null} />
      ) : null}

      <RunHistory
        runs={history}
        loading={historyLoading}
        error={historyError}
        selectedRunId={
          selectedHistorical?.id ?? result?.run.id ?? null
        }
        onSelect={(run) => {
          setResult(null);
          setSelectedHistorical(run);
        }}
        onRetry={() => void loadHistory()}
      />
    </section>
  );
}
