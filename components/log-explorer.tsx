"use client";

import { useEffect, useState, type FormEvent } from "react";
import { LogLevelBadge } from "@/components/log-level-badge";
import { getApiErrorMessage } from "@/lib/client-errors";
import {
  DEFAULT_LOG_EVENT_SORT,
  LOG_EVENT_SORT_VALUES,
  LOG_LEVEL_VALUES,
  MAX_LOG_EVENT_SEARCH_LENGTH,
  type LogEventDto,
  type LogEventsPageDto,
  type LogEventSort,
} from "@/lib/log-events";

const PAGE_SIZE = 25;

const SORT_LABELS: Record<LogEventSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  severity: "Highest severity first",
};

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Unknown time";
  }
  return date.toLocaleString();
}

function toIsoParam(value: string): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

interface AppliedFilters {
  level: string;
  search: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  level: "",
  search: "",
  from: "",
  to: "",
};

function LogEventRow({ event }: { event: LogEventDto }) {
  const hasMetadata = Object.keys(event.metadata).length > 0;

  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <LogLevelBadge level={event.level} />
        <time
          dateTime={event.timestamp}
          title={event.timestamp}
          className="text-xs text-muted-foreground"
        >
          {formatDateTime(event.timestamp)}
        </time>
        {event.service ? (
          <span className="rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-[11px] text-muted-foreground">
            {event.service}
          </span>
        ) : null}
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {event.id}
        </span>
      </div>
      <p className="mt-2 break-words whitespace-pre-wrap text-sm text-foreground">
        {event.message || "(empty message)"}
      </p>
      {hasMetadata || event.fingerprint ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            Event details
          </summary>
          <div className="mt-2 space-y-2">
            {event.fingerprint ? (
              <p className="font-mono text-[11px] break-all text-muted-foreground">
                Fingerprint: {event.fingerprint}
              </p>
            ) : null}
            {hasMetadata ? (
              <pre className="max-h-48 overflow-auto rounded bg-code p-2 text-[11px] text-code-foreground">
                {JSON.stringify(event.metadata, null, 2)}
              </pre>
            ) : null}
          </div>
        </details>
      ) : null}
    </li>
  );
}

export function LogExplorer({
  investigationId,
  refreshKey,
}: {
  investigationId: string;
  refreshKey: string;
}) {
  const [level, setLevel] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<LogEventSort>(DEFAULT_LOG_EVENT_SORT);
  const [page, setPage] = useState(1);

  const [data, setData] = useState<LogEventsPageDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  const hasActiveFilters = Boolean(
    applied.level || applied.search || applied.from || applied.to
  );

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams();
        params.set("page", String(page));
        params.set("pageSize", String(PAGE_SIZE));
        params.set("sort", sort);
        if (applied.level) {
          params.set("level", applied.level);
        }
        if (applied.search) {
          params.set("search", applied.search);
        }
        const fromIso = toIsoParam(applied.from);
        if (fromIso) {
          params.set("from", fromIso);
        }
        const toIso = toIsoParam(applied.to);
        if (toIso) {
          params.set("to", toIso);
        }

        const response = await fetch(
          `/api/investigations/${investigationId}/events?${params.toString()}`,
          { cache: "no-store" }
        );
        const payload = await response.json().catch(() => null);

        if (cancelled) {
          return;
        }

        if (!response.ok) {
          setError(
            getApiErrorMessage(payload, "Could not load log events for this upload.")
          );
          return;
        }

        setData(payload as LogEventsPageDto);
      } catch {
        if (!cancelled) {
          setError(
            "Could not load log events. Check your connection and try again."
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void Promise.resolve().then(load);
    return () => {
      cancelled = true;
    };
  }, [investigationId, applied, page, sort, refreshKey, retryKey]);

  function handleApplyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (fromInput && toInput) {
      const fromTime = new Date(fromInput).getTime();
      const toTime = new Date(toInput).getTime();
      if (
        !Number.isNaN(fromTime) &&
        !Number.isNaN(toTime) &&
        fromTime > toTime
      ) {
        setFilterError("Start time must be before or equal to end time.");
        return;
      }
    }

    setFilterError(null);
    setPage(1);
    setApplied({
      level,
      search: searchInput.trim(),
      from: fromInput,
      to: toInput,
    });
  }

  function handleClearFilters() {
    setLevel("");
    setSearchInput("");
    setFromInput("");
    setToInput("");
    setFilterError(null);
    setPage(1);
    setApplied(EMPTY_FILTERS);
  }

  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 0;
  const rangeStart =
    data && data.items.length > 0
      ? (data.page - 1) * data.pageSize + 1
      : 0;
  const rangeEnd = data ? rangeStart + data.items.length - 1 : 0;

  return (
    <section id="log-explorer" className="mb-6 space-y-4">
      <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Log explorer</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Search, sort, and filter events from the active upload only.
              Results are paginated and loaded on demand; an in-progress
              replacement upload stays hidden until it completes.
            </p>
          </div>
          <span
            className="rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-xs text-muted-foreground"
            aria-live="polite"
          >
            {data
              ? `${total.toLocaleString()} ${hasActiveFilters ? "matching " : ""}${total === 1 ? "event" : "events"}`
              : "Loading events"}
          </span>
        </div>

        <form onSubmit={handleApplyFilters} className="mt-4 space-y-3">
          <div>
            <label
              htmlFor="log-explorer-search"
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              Search
            </label>
            <input
              id="log-explorer-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              maxLength={MAX_LOG_EVENT_SEARCH_LENGTH}
              placeholder="Search log messages or service names"
              className="h-9 w-full rounded-lg border border-border-strong bg-card px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="log-explorer-level"
                className="mb-1 block text-xs font-medium text-muted-foreground"
              >
                Severity
              </label>
              <select
                id="log-explorer-level"
                value={level}
                onChange={(event) => setLevel(event.target.value)}
                className="h-9 w-full rounded-lg border border-border-strong bg-card px-2.5 text-sm text-foreground focus:border-ring focus:outline-none"
              >
                <option value="">All levels</option>
                {LOG_LEVEL_VALUES.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="log-explorer-sort"
                className="mb-1 block text-xs font-medium text-muted-foreground"
              >
                Sort order
              </label>
              <select
                id="log-explorer-sort"
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as LogEventSort);
                  setPage(1);
                }}
                className="h-9 w-full rounded-lg border border-border-strong bg-card px-2.5 text-sm text-foreground focus:border-ring focus:outline-none"
              >
                {LOG_EVENT_SORT_VALUES.map((value) => (
                  <option key={value} value={value}>
                    {SORT_LABELS[value]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="log-explorer-from"
                className="mb-1 block text-xs font-medium text-muted-foreground"
              >
                From (local time)
              </label>
              <input
                id="log-explorer-from"
                type="datetime-local"
                value={fromInput}
                onChange={(event) => setFromInput(event.target.value)}
                className="h-9 w-full rounded-lg border border-border-strong bg-card px-2.5 text-sm text-foreground focus:border-ring focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="log-explorer-to"
                className="mb-1 block text-xs font-medium text-muted-foreground"
              >
                To (local time)
              </label>
              <input
                id="log-explorer-to"
                type="datetime-local"
                value={toInput}
                onChange={(event) => setToInput(event.target.value)}
                className="h-9 w-full rounded-lg border border-border-strong bg-card px-2.5 text-sm text-foreground focus:border-ring focus:outline-none"
              />
            </div>
          </div>

          {filterError ? (
            <p className="text-sm text-danger-fg" role="alert">
              {filterError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              Apply filters
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              disabled={loading}
              className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-60"
            >
              Clear
            </button>
          </div>
        </form>
      </div>

      {error ? (
        <div
          className="rounded-xl border border-danger-border bg-danger-bg p-4 text-sm text-danger-fg"
          role="alert"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => setRetryKey((key) => key + 1)}
            className="mt-2 rounded-md border border-danger-border bg-card px-3 py-1.5 text-xs font-medium text-danger-fg hover:bg-danger-strong-bg"
          >
            Try again
          </button>
        </div>
      ) : null}

      <div className="rounded-xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Events
          </p>
          {loading && data ? (
            <span className="text-xs text-muted-foreground" aria-live="polite">
              Updating...
            </span>
          ) : null}
        </div>

        {loading && !data ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">Loading log events...</p>
        ) : data && data.items.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium text-foreground">
              {hasActiveFilters
                ? "No events match the current filters"
                : "No log events in the active upload"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {hasActiveFilters
                ? "Try widening the time range, changing the severity, or clearing the search."
                : "Upload a JSONL log file to see events here."}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleClearFilters}
                className="mt-3 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-subtle"
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : data ? (
          <>
            <ul className="divide-y divide-border-subtle">
              {data.items.map((event) => (
                <LogEventRow key={event.id} event={event} />
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-4 py-3">
              <p className="text-xs text-muted-foreground">
                Page {data.page} of {Math.max(1, totalPages)}
                {total > 0
                  ? ` · Showing ${rangeStart.toLocaleString()}–${rangeEnd.toLocaleString()} of ${total.toLocaleString()}`
                  : ""}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                  disabled={!data.hasPreviousPage || loading}
                  className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => setPage((current) => current + 1)}
                  disabled={!data.hasNextPage || loading}
                  className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
