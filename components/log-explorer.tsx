"use client";

import { useEffect, useState, type FormEvent } from "react";
import { getApiErrorMessage } from "@/lib/client-errors";
import {
  LOG_LEVEL_VALUES,
  MAX_LOG_EVENT_SEARCH_LENGTH,
  type LogEventDto,
  type LogEventsPageDto,
} from "@/lib/log-events";
import type { LogLevel } from "@/lib/log-parser";

const PAGE_SIZE = 25;

const LEVEL_STYLES: Record<LogLevel, string> = {
  TRACE: "bg-zinc-100 text-zinc-600 border-zinc-200",
  DEBUG: "bg-zinc-100 text-zinc-600 border-zinc-200",
  INFO: "bg-sky-50 text-sky-700 border-sky-200",
  WARN: "bg-amber-50 text-amber-700 border-amber-200",
  ERROR: "bg-red-50 text-red-700 border-red-200",
  FATAL: "bg-red-100 text-red-800 border-red-300",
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
        <LevelBadge level={event.level} />
        <time
          dateTime={event.timestamp}
          title={event.timestamp}
          className="text-xs text-zinc-500"
        >
          {formatDateTime(event.timestamp)}
        </time>
        {event.service ? (
          <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] text-zinc-600">
            {event.service}
          </span>
        ) : null}
        <span className="ml-auto font-mono text-[11px] text-zinc-400">
          {event.id}
        </span>
      </div>
      <p className="mt-2 break-words whitespace-pre-wrap text-sm text-zinc-800">
        {event.message || "(empty message)"}
      </p>
      {hasMetadata || event.fingerprint ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-800">
            Event details
          </summary>
          <div className="mt-2 space-y-2">
            {event.fingerprint ? (
              <p className="font-mono text-[11px] break-all text-zinc-500">
                Fingerprint: {event.fingerprint}
              </p>
            ) : null}
            {hasMetadata ? (
              <pre className="max-h-48 overflow-auto rounded bg-zinc-900 p-2 text-[11px] text-zinc-100">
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
  }, [investigationId, applied, page, refreshKey, retryKey]);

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
      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">Log explorer</h2>
            <p className="mt-1 text-xs text-zinc-500">
              Search and filter events from the active upload. Results are
              paginated and loaded on demand.
            </p>
          </div>
          <span
            className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-xs text-zinc-600"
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
              className="mb-1 block text-xs font-medium text-zinc-600"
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
              className="h-9 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="log-explorer-level"
                className="mb-1 block text-xs font-medium text-zinc-600"
              >
                Severity
              </label>
              <select
                id="log-explorer-level"
                value={level}
                onChange={(event) => setLevel(event.target.value)}
                className="h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none"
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
                htmlFor="log-explorer-from"
                className="mb-1 block text-xs font-medium text-zinc-600"
              >
                From (local time)
              </label>
              <input
                id="log-explorer-from"
                type="datetime-local"
                value={fromInput}
                onChange={(event) => setFromInput(event.target.value)}
                className="h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="log-explorer-to"
                className="mb-1 block text-xs font-medium text-zinc-600"
              >
                To (local time)
              </label>
              <input
                id="log-explorer-to"
                type="datetime-local"
                value={toInput}
                onChange={(event) => setToInput(event.target.value)}
                className="h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none"
              />
            </div>
          </div>

          {filterError ? (
            <p className="text-sm text-red-600" role="alert">
              {filterError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-9 items-center justify-center rounded-lg bg-zinc-900 px-3.5 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Apply filters
            </button>
            <button
              type="button"
              onClick={handleClearFilters}
              disabled={loading}
              className="inline-flex h-9 items-center justify-center rounded-lg border border-zinc-200 bg-white px-3.5 text-sm font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Clear
            </button>
          </div>
        </form>
      </div>

      {error ? (
        <div
          className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700"
          role="alert"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => setRetryKey((key) => key + 1)}
            className="mt-2 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
          >
            Try again
          </button>
        </div>
      ) : null}

      <div className="rounded-xl border border-zinc-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-4 py-3">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Events
          </p>
          {loading && data ? (
            <span className="text-xs text-zinc-400" aria-live="polite">
              Updating...
            </span>
          ) : null}
        </div>

        {loading && !data ? (
          <p className="px-4 py-6 text-sm text-zinc-500">Loading log events...</p>
        ) : data && data.items.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium text-zinc-700">
              {hasActiveFilters
                ? "No events match the current filters"
                : "No log events in the active upload"}
            </p>
            <p className="mt-1 text-sm text-zinc-500">
              {hasActiveFilters
                ? "Try widening the time range, changing the severity, or clearing the search."
                : "Upload a JSONL log file to see events here."}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleClearFilters}
                className="mt-3 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                Clear filters
              </button>
            ) : null}
          </div>
        ) : data ? (
          <>
            <ul className="divide-y divide-zinc-100">
              {data.items.map((event) => (
                <LogEventRow key={event.id} event={event} />
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 px-4 py-3">
              <p className="text-xs text-zinc-500">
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
                  className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => setPage((current) => current + 1)}
                  disabled={!data.hasNextPage || loading}
                  className="rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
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
