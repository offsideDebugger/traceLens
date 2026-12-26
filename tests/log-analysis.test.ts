import { describe, expect, test } from "bun:test";
import { parseLogLine } from "@/lib/log-parser";
import {
  alignBucketStart,
  buildIncidentTimeline,
  buildSpikes,
  buildTimeBuckets,
  chooseBucketSeconds,
  createEmptyAnalysis,
  detectSpikes,
  type ErrorGroupSummary,
  type SpikePoint,
} from "@/lib/log-analysis";

function points(counts: number[]): SpikePoint[] {
  return counts.map((count, index) => {
    const start = new Date(Date.UTC(2024, 0, 15, 10, index, 0)).toISOString();
    const end = new Date(Date.UTC(2024, 0, 15, 10, index + 1, 0)).toISOString();
    return { start, end, count };
  });
}

describe("analysis input handling", () => {
  test("events with missing or invalid timestamps never reach analysis", () => {
    const missing = parseLogLine(
      JSON.stringify({ level: "error", message: "missing timestamp" })
    );
    const invalid = parseLogLine(
      JSON.stringify({
        timestamp: "not-a-date",
        level: "error",
        message: "invalid timestamp",
      })
    );

    expect(missing.ok).toBe(false);
    expect(invalid.ok).toBe(false);
  });
});

describe("time distribution", () => {
  test("selects bucket sizes based on the investigation range", () => {
    expect(chooseBucketSeconds(0)).toBe(60);
    expect(chooseBucketSeconds(Number.NaN)).toBe(60);
    expect(chooseBucketSeconds(60 * 60 * 1000)).toBe(60);
    expect(chooseBucketSeconds(6 * 60 * 60 * 1000)).toBe(300);
    expect(chooseBucketSeconds(24 * 60 * 60 * 1000)).toBe(900);
    expect(chooseBucketSeconds(7 * 24 * 60 * 60 * 1000)).toBe(3600);
    expect(chooseBucketSeconds(30 * 24 * 60 * 60 * 1000)).toBe(21600);
    expect(chooseBucketSeconds(180 * 24 * 60 * 60 * 1000)).toBe(86400);
  });

  test("aligns bucket starts to bucket boundaries", () => {
    const aligned = alignBucketStart(
      new Date("2024-01-15T10:07:45.000Z"),
      300
    );
    expect(aligned.toISOString()).toBe("2024-01-15T10:05:00.000Z");
  });

  test("fills empty buckets and preserves sparse database counts", () => {
    const start = new Date("2024-01-15T10:00:00.000Z");
    const end = new Date("2024-01-15T10:04:30.000Z");
    const buckets = buildTimeBuckets(start, end, 60, [
      { bucketIndex: 0, totalEvents: 4, errorEvents: 1 },
      { bucketIndex: 2, totalEvents: 9, errorEvents: 3 },
      { bucketIndex: 4, totalEvents: 2, errorEvents: 0 },
    ]);

    expect(buckets).toHaveLength(5);
    expect(buckets.map((bucket) => bucket.totalEvents)).toEqual([4, 0, 9, 0, 2]);
    expect(buckets.map((bucket) => bucket.errorEvents)).toEqual([1, 0, 3, 0, 0]);
    expect(buckets[0]?.start).toBe("2024-01-15T10:00:00.000Z");
    expect(buckets[0]?.end).toBe("2024-01-15T10:01:00.000Z");
  });

  test("handles empty datasets and invalid ranges safely", () => {
    expect(
      buildTimeBuckets(
        new Date("not-a-date"),
        new Date("2024-01-15T10:00:00.000Z"),
        60,
        []
      )
    ).toEqual([]);
    expect(
      buildTimeBuckets(
        new Date("2024-01-15T10:05:00.000Z"),
        new Date("2024-01-15T10:00:00.000Z"),
        60,
        []
      )
    ).toEqual([]);
    expect(
      buildTimeBuckets(
        new Date("2024-01-15T10:00:00.000Z"),
        new Date("2024-01-15T10:00:00.000Z"),
        60,
        []
      )
    ).toHaveLength(1);
  });
});

describe("spike detection", () => {
  test("does not flag normal fluctuations", () => {
    const normal = detectSpikes(points([4, 5, 6, 5, 4, 6, 5, 6]));
    expect(normal).toEqual([]);
  });

  test("flags a clear abnormal burst against the preceding baseline", () => {
    const spikes = detectSpikes(points([2, 3, 2, 2, 3, 2, 20]));
    expect(spikes).toHaveLength(1);
    expect(spikes[0]?.index).toBe(6);
    expect(spikes[0]?.count).toBe(20);
    expect(spikes[0]?.baselineMean).toBe(2.33);
    expect(spikes[0]?.ratio).toBe(8.57);
  });

  test("requires enough baseline buckets before flagging", () => {
    expect(detectSpikes(points([0, 100]))).toEqual([]);
    expect(detectSpikes(points([0, 0, 100]))).toEqual([]);
  });

  test("flags a spike from an empty baseline only above the minimum count", () => {
    expect(detectSpikes(points([0, 0, 0, 4]))).toEqual([]);
    const spikes = detectSpikes(points([0, 0, 0, 5]));
    expect(spikes).toHaveLength(1);
    expect(spikes[0]?.ratio).toBeNull();
  });

  test("does not flag small bumps on a high steady baseline", () => {
    expect(detectSpikes(points([100, 100, 100, 100, 105]))).toEqual([]);
    const spikes = detectSpikes(points([100, 100, 100, 100, 250]));
    expect(spikes).toHaveLength(1);
    expect(spikes[0]?.count).toBe(250);
  });

  test("thresholds are configurable internally", () => {
    const spikes = detectSpikes(points([1, 1, 1, 3]), {
      minSpikeCount: 3,
      minRatio: 2,
    });
    expect(spikes).toHaveLength(1);
    expect(spikes[0]?.count).toBe(3);
  });

  test("builds separate error and volume spikes", () => {
    const buckets = buildTimeBuckets(
      new Date("2024-01-15T10:00:00.000Z"),
      new Date("2024-01-15T10:07:59.000Z"),
      60,
      [
        { bucketIndex: 0, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 1, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 2, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 3, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 4, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 5, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 6, totalEvents: 10, errorEvents: 0 },
        { bucketIndex: 7, totalEvents: 50, errorEvents: 40 },
      ]
    );

    const spikes = buildSpikes(buckets);
    expect(spikes.map((spike) => spike.kind).sort()).toEqual([
      "error_spike",
      "volume_spike",
    ]);
    expect(spikes.every((spike) => spike.bucketStart === buckets[7]?.start)).toBe(
      true
    );
  });
});

describe("incident timeline", () => {
  const groups: ErrorGroupSummary[] = [
    {
      fingerprint: "b".repeat(64),
      message: "Payment failed for order 12345",
      level: "ERROR",
      count: 12,
      firstSeen: "2024-01-15T10:02:00.000Z",
      lastSeen: "2024-01-15T10:20:00.000Z",
    },
    {
      fingerprint: "a".repeat(64),
      message: "Single transient error",
      level: "ERROR",
      count: 1,
      firstSeen: "2024-01-15T10:01:00.000Z",
      lastSeen: "2024-01-15T10:01:00.000Z",
    },
  ];

  test("orders recurring errors and spikes chronologically", () => {
    const spikes = [
      {
        kind: "error_spike" as const,
        bucketStart: "2024-01-15T10:05:00.000Z",
        bucketEnd: "2024-01-15T10:06:00.000Z",
        count: 15,
        baselineMean: 1,
        threshold: 5,
        ratio: 15,
      },
    ];
    const timeline = buildIncidentTimeline(groups, spikes);

    expect(timeline.map((event) => event.kind)).toEqual([
      "recurring_error",
      "error_spike",
    ]);
    expect(timeline[0]?.count).toBe(12);
    expect(timeline[0]?.message).toBe("Payment failed for order 12345");
    expect(timeline[1]?.count).toBe(15);
    expect(timeline.some((event) => event.message === "Single transient error")).toBe(
      false
    );
  });

  test("returns an empty timeline for an empty investigation", () => {
    const empty = createEmptyAnalysis("investigation-id");
    expect(empty.timeDistribution.buckets).toEqual([]);
    expect(empty.errorGroups).toEqual([]);
    expect(empty.spikes).toEqual([]);
    expect(empty.timeline).toEqual([]);
    expect(empty.firstEventAt).toBeNull();
    expect(empty.lastEventAt).toBeNull();
  });
});
