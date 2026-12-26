"use client";

import { useEffect, useState } from "react";
import { getApiErrorMessage } from "@/lib/client-errors";
import type {
  ErrorGroupSummary,
  InvestigationAnalysisDto,
  TimelineEvent,
} from "@/lib/log-analysis";
import type { LogLevel } from "@/lib/log-parser";

const LEVEL_STYLES: Record<LogLevel, string> = {
  TRACE: "bg-zinc-100 text-zinc-600 border-zinc-200",
  DEBUG: "bg-zinc-100 text-zinc-600 border-zinc-200",
  INFO: "bg-sky-50 text-sky-700 border-sky-200",
  WARN: "bg-amber-50 text-amber-700 border-amber-200",
  ERROR: "bg-red-50 text-red-700 border-red-200",
  FATAL: "bg-red-100 text-red-800 border-red-300",
};

const TIMELINE_KIND_STYLES: Record<TimelineEvent["kind"], string> = {
  recurring_error: "bg-zinc-100 text-zinc-700 border-zinc-200",
  error_spike: "bg-red-50 text-red-700 border-red-200",
  volume_spike: "bg-amber-50 text-amber-700 border-amber-200",
};

const TIMELINE_KIND_LABELS: Record<TimelineEvent["kind"], string> = {
  recurring_error: "Recurring error",
  error_spike: "Error spike",
  volume_spike: "Volume spike",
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

function formatCount(value: number): string {
  return value.toLocaleString();
}

function formatBucketSize(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  if (seconds < 3600) {
    const minutes = seconds / 60;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (seconds < 86400) {
    const hours = seconds / 3600;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  const days = seconds / 86400;
  return `${days} day${days === 1 ? "" : "s"}`;
}

function ErrorGroupsSection({ groups }: { groups: ErrorGroupSummary[] }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">
            Recurring errors
          </h2>
          <p className="mt-1 text-xs text-zinc-500">
            Grouped by deterministic fingerprint using severity, normalized
            message, and stack trace.
          </p>
        </div>
        <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-xs text-zinc-600">
          {groups.length} {groups.length === 1 ? "group" : "groups"}
        </span>
      </div>

      {groups.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-zinc-200 bg-zinc-50 px-4 py-5 text-sm text-zinc-500">
          No recurring errors were found in the active upload.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-zinc-100">
          {groups.map((group) => (
            <li key={group.fingerprint} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <LevelBadge level={group.level} />
                    <p className="break-words text-sm font-medium text-zinc-900">
                      {group.message || "(empty message)"}
                    </p>
                  </div>
                  <p className="mt-1 text-xs text-zinc-500">
                    First seen {formatDateTime(group.firstSeen)} · Last seen{" "}
                    {formatDateTime(group.lastSeen)}
                  </p>
                  <p
                    className="mt-1 truncate font-mono text-[11px] text-zinc-400"
                    title={group.fingerprint}
                  >
                    Fingerprint: {group.fingerprint.slice(0, 16)}…
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-semibold text-zinc-900">
                    {formatCount(group.count)}
                  </p>
                  <p className="text-[11px] uppercase tracking-wide text-zinc-400">
                    {group.count === 1 ? "occurrence" : "occurrences"}
                  </p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TimeDistributionSection({
  analysis,
}: {
  analysis: InvestigationAnalysisDto;
}) {
  const buckets = analysis.timeDistribution.buckets;
  const maxBucketTotal = Math.max(
    1,
    ...buckets.map((bucket) => bucket.totalEvents)
  );
  const volumeSpikeStarts = new Set(
    analysis.spikes
      .filter((spike) => spike.kind === "volume_spike")
      .map((spike) => spike.bucketStart)
  );
  const errorSpikeStarts = new Set(
    analysis.spikes
      .filter((spike) => spike.kind === "error_spike")
      .map((spike) => spike.bucketStart)
  );
  const firstBucket = buckets[0];
  const lastBucket = buckets[buckets.length - 1];

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900">
            Event frequency over time
          </h2>
          <p className="mt-1 text-xs text-zinc-500">
            {formatCount(analysis.totalEvents)} events and{" "}
            {formatCount(analysis.errorEvents)} errors in{" "}
            {formatBucketSize(analysis.timeDistribution.bucketSeconds)} buckets.
          </p>
        </div>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-xs ${
            analysis.spikes.length > 0
              ? "border-amber-200 bg-amber-50 text-amber-700"
              : "border-zinc-200 bg-zinc-50 text-zinc-600"
          }`}
        >
          {analysis.spikes.length > 0
            ? `${analysis.spikes.length} ${analysis.spikes.length === 1 ? "spike" : "spikes"} detected`
            : "No spikes detected"}
        </span>
      </div>

      {buckets.length === 0 || !firstBucket || !lastBucket ? (
        <p className="mt-4 rounded-lg border border-dashed border-zinc-200 bg-zinc-50 px-4 py-5 text-sm text-zinc-500">
          No timestamped events to chart yet.
        </p>
      ) : (
        <>
          <div className="mt-4 flex h-36 items-end gap-1 overflow-x-auto rounded-lg border border-zinc-100 bg-zinc-50/60 p-3">
            {buckets.map((bucket) => {
              const isErrorSpike = errorSpikeStarts.has(bucket.start);
              const isVolumeSpike = volumeSpikeStarts.has(bucket.start);
              const isSpike = isErrorSpike || isVolumeSpike;
              const totalPercent =
                bucket.totalEvents > 0
                  ? Math.max(
                      4,
                      Math.round((bucket.totalEvents / maxBucketTotal) * 100)
                    )
                  : 2;
              const errorPercent =
                bucket.totalEvents > 0
                  ? Math.round(
                      (bucket.errorEvents / bucket.totalEvents) * 100
                    )
                  : 0;

              return (
                <div
                  key={bucket.start}
                  className="flex h-full min-w-[6px] flex-1 items-end"
                  title={`${formatDateTime(bucket.start)} — ${formatCount(bucket.totalEvents)} events, ${formatCount(bucket.errorEvents)} errors${isSpike ? " (spike)" : ""}`}
                >
                  <div
                    className={`relative w-full rounded-t ${
                      bucket.totalEvents === 0
                        ? "bg-zinc-200"
                        : isSpike
                          ? "bg-amber-500 ring-2 ring-amber-300"
                          : "bg-zinc-700"
                    }`}
                    style={{ height: `${totalPercent}%` }}
                  >
                    {bucket.errorEvents > 0 ? (
                      <div
                        className="absolute bottom-0 left-0 right-0 rounded-t bg-red-500"
                        style={{ height: `${errorPercent}%` }}
                      />
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span>{formatDateTime(firstBucket.start)}</span>
            <span className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-sm bg-zinc-700" />
                Events
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-sm bg-red-500" />
                Errors
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-sm bg-amber-500" />
                Spike
              </span>
            </span>
            <span>{formatDateTime(lastBucket.end)}</span>
          </div>
        </>
      )}
    </div>
  );
}

function TimelineSection({ timeline }: { timeline: TimelineEvent[] }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
      <h2 className="text-sm font-semibold text-zinc-900">Incident timeline</h2>
      <p className="mt-1 text-xs text-zinc-500">
        Error spikes, volume spikes, and important recurring errors in
        chronological order.
      </p>

      {timeline.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-zinc-200 bg-zinc-50 px-4 py-5 text-sm text-zinc-500">
          No notable incidents detected in the active upload.
        </p>
      ) : (
        <ol className="mt-4 space-y-3 border-l border-zinc-200 pl-4">
          {timeline.map((item) => (
            <li key={item.id} className="relative">
              <span
                className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white ${
                  item.kind === "error_spike"
                    ? "bg-red-500"
                    : item.kind === "volume_spike"
                      ? "bg-amber-500"
                      : "bg-zinc-500"
                }`}
              />
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-zinc-500">
                  {formatDateTime(item.timestamp)}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${TIMELINE_KIND_STYLES[item.kind]}`}
                >
                  {TIMELINE_KIND_LABELS[item.kind]}
                </span>
                {item.level ? <LevelBadge level={item.level} /> : null}
                <span className="text-[11px] text-zinc-400">
                  {formatCount(item.count)}
                </span>
              </div>
              <p className="mt-1 text-sm font-medium text-zinc-900">
                {item.title}
              </p>
              {item.message ? (
                <p className="mt-0.5 break-words text-sm text-zinc-600">
                  {item.message}
                </p>
              ) : null}
              <p className="mt-0.5 text-xs text-zinc-500">{item.description}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function InvestigationAnalysis({
  investigationId,
  refreshKey,
}: {
  investigationId: string;
  refreshKey: string;
}) {
  const [analysis, setAnalysis] = useState<InvestigationAnalysisDto | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);

      try {
        const response = await fetch(
          `/api/investigations/${investigationId}/analysis`,
          { cache: "no-store" }
        );
        const payload = await response.json().catch(() => null);

        if (cancelled) {
          return;
        }

        if (!response.ok) {
          setError(
            getApiErrorMessage(payload, "Could not load analysis for this upload.")
          );
          return;
        }

        setAnalysis(payload as InvestigationAnalysisDto);
      } catch {
        if (!cancelled) {
          setError(
            "Could not load analysis. Check your connection and try again."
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
  }, [investigationId, refreshKey, retryKey]);

  if (loading && !analysis) {
    return (
      <section className="mb-6 rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-zinc-900">Log analysis</h2>
        <p className="mt-2 text-sm text-zinc-500">Loading analysis...</p>
      </section>
    );
  }

  if (error && !analysis) {
    return (
      <section className="mb-6 rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        <p>{error}</p>
        <button
          type="button"
          onClick={() => setRetryKey((key) => key + 1)}
          className="mt-3 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
        >
          Try again
        </button>
      </section>
    );
  }

  if (!analysis) {
    return null;
  }

  return (
    <section className="mb-6 space-y-6">
      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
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

      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">
              Deterministic log analysis
            </h2>
            <p className="mt-1 text-xs text-zinc-500">
              Error groups, event frequency, and spikes from the active upload.
              No LLM required.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600">
            <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5">
              {formatCount(analysis.totalEvents)} events
            </span>
            <span className="rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-red-700">
              {formatCount(analysis.errorEvents)} errors
            </span>
          </div>
        </div>
        {analysis.firstEventAt && analysis.lastEventAt ? (
          <p className="mt-3 text-xs text-zinc-500">
            Activity window: {formatDateTime(analysis.firstEventAt)} to{" "}
            {formatDateTime(analysis.lastEventAt)}
          </p>
        ) : null}
      </div>

      <ErrorGroupsSection groups={analysis.errorGroups} />
      <TimeDistributionSection analysis={analysis} />
      <TimelineSection timeline={analysis.timeline} />
    </section>
  );
}
