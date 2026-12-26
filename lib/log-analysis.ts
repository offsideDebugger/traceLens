import type { LogLevel } from "@/lib/log-parser";

export const DEFAULT_BUCKET_SECONDS = 60;
export const MAX_TIME_BUCKETS = 500;

export interface ErrorGroupSummary {
  fingerprint: string;
  message: string;
  level: LogLevel;
  count: number;
  firstSeen: string;
  lastSeen: string;
}

export interface TimeBucket {
  start: string;
  end: string;
  totalEvents: number;
  errorEvents: number;
}

export type SpikeKind = "volume_spike" | "error_spike";

export interface Spike {
  kind: SpikeKind;
  bucketStart: string;
  bucketEnd: string;
  count: number;
  baselineMean: number;
  threshold: number;
  ratio: number | null;
}

export type TimelineEventKind = "error_spike" | "volume_spike" | "recurring_error";

export interface TimelineEvent {
  id: string;
  timestamp: string;
  kind: TimelineEventKind;
  title: string;
  description: string;
  count: number;
  level: LogLevel | null;
  fingerprint: string | null;
  message: string | null;
}

export interface TimeDistribution {
  bucketSeconds: number;
  buckets: TimeBucket[];
}

export interface InvestigationAnalysisDto {
  investigationId: string;
  activeUploadId: string | null;
  totalEvents: number;
  errorEvents: number;
  firstEventAt: string | null;
  lastEventAt: string | null;
  bucketSeconds: number;
  errorGroups: ErrorGroupSummary[];
  timeDistribution: TimeDistribution;
  spikes: Spike[];
  timeline: TimelineEvent[];
}

export interface BucketCountRow {
  bucketIndex: number;
  totalEvents: number;
  errorEvents: number;
}

/**
 * Pick a readable bucket width for the active time range. Widths grow as the
 * range grows so responses stay small without loading events into memory.
 */
export function chooseBucketSeconds(rangeMs: number): number {
  if (!Number.isFinite(rangeMs) || rangeMs <= 0) {
    return DEFAULT_BUCKET_SECONDS;
  }

  const hour = 60 * 60 * 1000;
  const day = 24 * hour;
  let bucketSeconds: number;

  if (rangeMs <= hour) {
    bucketSeconds = 60;
  } else if (rangeMs <= 6 * hour) {
    bucketSeconds = 5 * 60;
  } else if (rangeMs <= day) {
    bucketSeconds = 15 * 60;
  } else if (rangeMs <= 7 * day) {
    bucketSeconds = 60 * 60;
  } else if (rangeMs <= 30 * day) {
    bucketSeconds = 6 * 60 * 60;
  } else if (rangeMs <= 180 * day) {
    bucketSeconds = 24 * 60 * 60;
  } else if (rangeMs <= 2 * 365 * day) {
    bucketSeconds = 7 * 24 * 60 * 60;
  } else {
    bucketSeconds = 30 * 24 * 60 * 60;
  }

  while (rangeMs / (bucketSeconds * 1000) > MAX_TIME_BUCKETS) {
    bucketSeconds *= 2;
  }

  return bucketSeconds;
}

export function alignBucketStart(date: Date, bucketSeconds: number): Date {
  const stepMs = bucketSeconds * 1000;
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(stepMs) || stepMs <= 0) {
    return new Date(date.getTime());
  }
  return new Date(Math.floor(date.getTime() / stepMs) * stepMs);
}

function toCount(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }
  return Math.trunc(parsed);
}

/**
 * Expand sparse database bucket counts into a contiguous, empty-bucket-aware
 * time series. Invalid ranges or oversized spans return an empty series.
 */
export function buildTimeBuckets(
  rangeStart: Date,
  rangeEnd: Date,
  bucketSeconds: number,
  counts: BucketCountRow[]
): TimeBucket[] {
  const startMs = rangeStart.getTime();
  const endMs = rangeEnd.getTime();
  const stepMs = bucketSeconds * 1000;

  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    !Number.isFinite(stepMs) ||
    stepMs <= 0 ||
    endMs < startMs
  ) {
    return [];
  }

  const lastIndex = Math.floor((endMs - startMs) / stepMs);
  if (
    !Number.isSafeInteger(lastIndex) ||
    lastIndex < 0 ||
    lastIndex + 1 > MAX_TIME_BUCKETS
  ) {
    return [];
  }

  const byIndex = new Map<number, BucketCountRow>();
  for (const row of counts) {
    const index = Number(row.bucketIndex);
    if (
      Number.isInteger(index) &&
      index >= 0 &&
      index <= lastIndex
    ) {
      byIndex.set(index, row);
    }
  }

  const buckets: TimeBucket[] = [];
  for (let index = 0; index <= lastIndex; index += 1) {
    const row = byIndex.get(index);
    const totalEvents = toCount(row?.totalEvents);
    const errorEvents = Math.min(totalEvents, toCount(row?.errorEvents));
    buckets.push({
      start: new Date(startMs + index * stepMs).toISOString(),
      end: new Date(startMs + (index + 1) * stepMs).toISOString(),
      totalEvents,
      errorEvents,
    });
  }

  return buckets;
}

export interface SpikeDetectionConfig {
  baselineBuckets: number;
  minBaselineBuckets: number;
  stddevMultiplier: number;
  minSpikeCount: number;
  minRatio: number;
}

export const DEFAULT_SPIKE_CONFIG: SpikeDetectionConfig = {
  baselineBuckets: 6,
  minBaselineBuckets: 3,
  stddevMultiplier: 3,
  minSpikeCount: 5,
  minRatio: 2,
};

export interface SpikePoint {
  start: string;
  end: string;
  count: number;
}

export interface DetectedSpike {
  index: number;
  bucketStart: string;
  bucketEnd: string;
  count: number;
  baselineMean: number;
  threshold: number;
  ratio: number | null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Simple, explainable spike detector: compare each bucket with the mean and
 * standard deviation of the preceding baseline buckets. A bucket is a spike
 * only when it is at least minSpikeCount, at least stddevMultiplier standard
 * deviations above the baseline mean, and at least minRatio times the baseline
 * mean (or minSpikeCount when the baseline is zero).
 */
export function detectSpikes(
  points: SpikePoint[],
  overrides: Partial<SpikeDetectionConfig> = {}
): DetectedSpike[] {
  const config = { ...DEFAULT_SPIKE_CONFIG, ...overrides };
  const spikes: DetectedSpike[] = [];

  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (!point) {
      continue;
    }

    const baselineStart = Math.max(0, index - config.baselineBuckets);
    const baseline = points
      .slice(baselineStart, index)
      .map((item) => Math.max(0, Number(item.count) || 0));

    if (baseline.length < config.minBaselineBuckets) {
      continue;
    }

    const count = Math.max(0, Number(point.count) || 0);
    if (count <= 0) {
      continue;
    }

    const sum = baseline.reduce((total, value) => total + value, 0);
    const mean = sum / baseline.length;
    const variance =
      baseline.reduce((total, value) => total + (value - mean) ** 2, 0) /
      baseline.length;
    const stddev = Math.sqrt(variance);
    const threshold = Math.max(
      config.minSpikeCount,
      mean + config.stddevMultiplier * stddev
    );

    const ratioOk =
      mean > 0 ? count >= mean * config.minRatio : count >= config.minSpikeCount;

    if (count >= threshold && ratioOk) {
      spikes.push({
        index,
        bucketStart: point.start,
        bucketEnd: point.end,
        count,
        baselineMean: round2(mean),
        threshold: round2(threshold),
        ratio: mean > 0 ? round2(count / mean) : null,
      });
    }
  }

  return spikes;
}

export function buildSpikes(buckets: TimeBucket[]): Spike[] {
  const volume = detectSpikes(
    buckets.map((bucket) => ({
      start: bucket.start,
      end: bucket.end,
      count: bucket.totalEvents,
    }))
  ).map<Spike>((spike) => ({
    kind: "volume_spike",
    bucketStart: spike.bucketStart,
    bucketEnd: spike.bucketEnd,
    count: spike.count,
    baselineMean: spike.baselineMean,
    threshold: spike.threshold,
    ratio: spike.ratio,
  }));

  const errors = detectSpikes(
    buckets.map((bucket) => ({
      start: bucket.start,
      end: bucket.end,
      count: bucket.errorEvents,
    }))
  )
    .filter((spike) => spike.count > 0)
    .map<Spike>((spike) => ({
      kind: "error_spike",
      bucketStart: spike.bucketStart,
      bucketEnd: spike.bucketEnd,
      count: spike.count,
      baselineMean: spike.baselineMean,
      threshold: spike.threshold,
      ratio: spike.ratio,
    }));

  return [...errors, ...volume].sort((a, b) => {
    const timeDiff =
      Date.parse(a.bucketStart) - Date.parse(b.bucketStart);
    if (timeDiff !== 0 && Number.isFinite(timeDiff)) {
      return timeDiff;
    }
    return a.kind.localeCompare(b.kind);
  });
}

export interface TimelineOptions {
  maxRecurringErrors?: number;
  minRecurringCount?: number;
  maxEvents?: number;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Combine spikes and the most important recurring error groups into one
 * chronological timeline. Pure and deterministic for a given analysis payload.
 */
export function buildIncidentTimeline(
  groups: ErrorGroupSummary[],
  spikes: Spike[],
  options: TimelineOptions = {}
): TimelineEvent[] {
  const maxRecurringErrors = options.maxRecurringErrors ?? 5;
  const minRecurringCount = options.minRecurringCount ?? 2;
  const maxEvents = options.maxEvents ?? 100;

  const events: TimelineEvent[] = [];

  const recurring = [...groups]
    .filter(
      (group) =>
        group.count >= minRecurringCount &&
        Number.isFinite(Date.parse(group.firstSeen)) &&
        Number.isFinite(Date.parse(group.lastSeen))
    )
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      const lastSeenDiff = Date.parse(b.lastSeen) - Date.parse(a.lastSeen);
      if (lastSeenDiff !== 0) return lastSeenDiff;
      return a.fingerprint.localeCompare(b.fingerprint);
    })
    .slice(0, maxRecurringErrors);

  for (const group of recurring) {
    events.push({
      id: `recurring_error:${group.fingerprint}`,
      timestamp: group.firstSeen,
      kind: "recurring_error",
      title: `Recurring ${group.level} error`,
      description: `Seen ${group.count} times; last seen ${group.lastSeen}`,
      count: group.count,
      level: group.level,
      fingerprint: group.fingerprint,
      message: group.message || "(empty message)",
    });
  }

  for (const spike of spikes) {
    if (!Number.isFinite(Date.parse(spike.bucketStart))) {
      continue;
    }

    const isError = spike.kind === "error_spike";
    const ratioText =
      spike.ratio === null
        ? "no baseline traffic"
        : `${formatNumber(spike.ratio)}x baseline`;

    events.push({
      id: `${spike.kind}:${spike.bucketStart}`,
      timestamp: spike.bucketStart,
      kind: spike.kind,
      title: isError ? "Error spike" : "Event volume spike",
      description: `${spike.count} ${isError ? "errors" : "events"} (baseline avg ${formatNumber(spike.baselineMean)}, ${ratioText})`,
      count: spike.count,
      level: isError ? "ERROR" : null,
      fingerprint: null,
      message: null,
    });
  }

  events.sort((a, b) => {
    const timeDiff = Date.parse(a.timestamp) - Date.parse(b.timestamp);
    if (timeDiff !== 0 && Number.isFinite(timeDiff)) {
      return timeDiff;
    }
    return a.id.localeCompare(b.id);
  });

  return events.slice(0, maxEvents);
}

export function createEmptyAnalysis(
  investigationId: string,
  activeUploadId: string | null = null
): InvestigationAnalysisDto {
  return {
    investigationId,
    activeUploadId,
    totalEvents: 0,
    errorEvents: 0,
    firstEventAt: null,
    lastEventAt: null,
    bucketSeconds: DEFAULT_BUCKET_SECONDS,
    errorGroups: [],
    timeDistribution: {
      bucketSeconds: DEFAULT_BUCKET_SECONDS,
      buckets: [],
    },
    spikes: [],
    timeline: [],
  };
}
