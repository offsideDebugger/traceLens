import { describe, expect, test } from "bun:test";
import {
  buildBoundedEvidence,
  extractQuestionTerms,
  MAX_EVIDENCE_CONTEXT_CHARS,
  MAX_EVIDENCE_EVENTS,
  MAX_EVIDENCE_MESSAGE_CHARS,
  selectRelevantErrorGroups,
  selectRelevantSpikes,
  type RawEvidenceEvent,
} from "@/lib/evidence-selection";
import type { ErrorGroupSummary, Spike } from "@/lib/log-analysis";

function rawEvent(
  index: number,
  overrides: Partial<RawEvidenceEvent> = {}
): RawEvidenceEvent {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    timestamp: new Date(Date.UTC(2024, 0, 15, 10, 0, index)).toISOString(),
    level: "ERROR",
    service: "api",
    message: `Payment failed for order ${index}`,
    metadata: { index },
    ...overrides,
  };
}

describe("evidence selection bounds", () => {
  test("extracts bounded question terms without generic stop words", () => {
    const terms = extractQuestionTerms(
      "Why did the payment error rate increase around the checkout timeout?"
    );
    expect(terms).toContain("payment");
    expect(terms).toContain("error");
    expect(terms).toContain("checkout");
    expect(terms).not.toContain("the");
    expect(terms).not.toContain("why");
    expect(terms.length).toBeLessThanOrEqual(6);
  });

  test("caps event count, deduplicates IDs, and preserves ID/timestamp", () => {
    const candidates = [
      rawEvent(1),
      rawEvent(1),
      ...Array.from({ length: 40 }, (_, index) => rawEvent(index + 2)),
    ];
    const evidence = buildBoundedEvidence(candidates);

    expect(evidence).toHaveLength(MAX_EVIDENCE_EVENTS);
    expect(new Set(evidence.map((event) => event.id)).size).toBe(
      MAX_EVIDENCE_EVENTS
    );
    expect(evidence[0]?.id).toBe(rawEvent(1).id);
    expect(evidence[0]?.timestamp).toBe(String(rawEvent(1).timestamp));
  });

  test("caps serialized context size even with large messages and metadata", () => {
    const candidates = Array.from({ length: 24 }, (_, index) =>
      rawEvent(index, {
        message: "x".repeat(5000),
        metadata: { huge: "y".repeat(10000), nested: { value: "z".repeat(5000) } },
      })
    );
    const evidence = buildBoundedEvidence(candidates);

    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.length).toBeLessThanOrEqual(MAX_EVIDENCE_EVENTS);
    expect(JSON.stringify(evidence).length).toBeLessThanOrEqual(
      MAX_EVIDENCE_CONTEXT_CHARS
    );
    expect(evidence[0]?.message.length).toBeLessThanOrEqual(
      MAX_EVIDENCE_MESSAGE_CHARS
    );
  });

  test("returns an empty evidence set when there are no candidates", () => {
    expect(buildBoundedEvidence([])).toEqual([]);
  });

  test("prefers relevance order supplied by the selector", () => {
    const evidence = buildBoundedEvidence(
      [rawEvent(1), rawEvent(2), rawEvent(3)],
      { maxEvents: 2, maxChars: MAX_EVIDENCE_CONTEXT_CHARS }
    );
    expect(evidence.map((event) => event.id)).toEqual([
      rawEvent(1).id,
      rawEvent(2).id,
    ]);
  });
});

describe("evidence relevance ranking", () => {
  const groups: ErrorGroupSummary[] = [
    {
      fingerprint: "a".repeat(64),
      message: "Database connection timed out",
      level: "ERROR",
      count: 100,
      firstSeen: "2024-01-15T10:00:00.000Z",
      lastSeen: "2024-01-15T10:10:00.000Z",
    },
    {
      fingerprint: "b".repeat(64),
      message: "Payment failed for order 12345",
      level: "ERROR",
      count: 2,
      firstSeen: "2024-01-15T10:00:00.000Z",
      lastSeen: "2024-01-15T10:01:00.000Z",
    },
  ];

  test("ranks question-matching error groups ahead of unrelated frequent groups", () => {
    const selected = selectRelevantErrorGroups(groups, ["payment", "order"]);
    expect(selected[0]?.message).toBe("Payment failed for order 12345");
  });

  test("ranks error spikes ahead of volume spikes when relevant", () => {
    const spikes: Spike[] = [
      {
        kind: "volume_spike",
        bucketStart: "2024-01-15T10:05:00.000Z",
        bucketEnd: "2024-01-15T10:06:00.000Z",
        count: 100,
        baselineMean: 10,
        threshold: 20,
        ratio: 10,
      },
      {
        kind: "error_spike",
        bucketStart: "2024-01-15T10:06:00.000Z",
        bucketEnd: "2024-01-15T10:07:00.000Z",
        count: 12,
        baselineMean: 1,
        threshold: 5,
        ratio: 12,
      },
    ];
    const selected = selectRelevantSpikes(spikes, ["error"]);
    expect(selected[0]?.kind).toBe("error_spike");
  });
});
