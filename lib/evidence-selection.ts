import type {
  ErrorGroupSummary,
  Spike,
  TimelineEvent,
} from "@/lib/log-analysis";
import type { LogLevel } from "@/lib/log-parser";

export const MAX_EVIDENCE_EVENTS = 24;
export const MAX_EVIDENCE_CONTEXT_CHARS = 18000;
export const MAX_EVIDENCE_MESSAGE_CHARS = 800;
export const MAX_EVIDENCE_SERVICE_CHARS = 120;
export const MAX_EVIDENCE_METADATA_CHARS = 400;
export const MAX_QUESTION_TERMS = 6;
export const MAX_RELEVANT_ERROR_GROUPS = 5;
export const MAX_SPIKE_WINDOWS = 3;
export const MAX_QUESTION_EVENTS = 8;
export const MAX_EVENTS_PER_ERROR_GROUP = 2;
export const MAX_EVENTS_PER_SPIKE_WINDOW = 5;

export interface EvidenceEvent {
  id: string;
  timestamp: string;
  level: LogLevel;
  service: string | null;
  message: string;
  metadata: Record<string, unknown>;
}

export interface RawEvidenceEvent {
  id: string;
  timestamp: Date | string;
  level: LogLevel;
  service: string | null;
  message: string;
  metadata: Record<string, unknown> | null;
}

const QUESTION_STOP_WORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "an",
  "and",
  "appear",
  "appeared",
  "appears",
  "are",
  "around",
  "as",
  "at",
  "be",
  "been",
  "before",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "during",
  "for",
  "from",
  "had",
  "has",
  "have",
  "how",
  "in",
  "into",
  "is",
  "it",
  "its",
  "most",
  "of",
  "on",
  "or",
  "relevant",
  "should",
  "that",
  "the",
  "their",
  "them",
  "there",
  "these",
  "they",
  "this",
  "those",
  "time",
  "times",
  "to",
  "was",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
]);

export function extractQuestionTerms(question: string): string[] {
  const terms = question
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9-]*/g);

  if (!terms) {
    return [];
  }

  const unique: string[] = [];
  for (const term of terms) {
    const normalized = term.replace(/^-+|-+$/g, "");
    if (
      normalized.length < 2 ||
      QUESTION_STOP_WORDS.has(normalized) ||
      unique.includes(normalized)
    ) {
      continue;
    }
    unique.push(normalized);
    if (unique.length >= MAX_QUESTION_TERMS) {
      break;
    }
  }

  return unique;
}

function severityBonus(level: LogLevel): number {
  switch (level) {
    case "FATAL":
      return 3;
    case "ERROR":
      return 2;
    case "WARN":
      return 1;
    default:
      return 0;
  }
}

function parseTime(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function groupOverlapsSpike(group: ErrorGroupSummary, spikes: Spike[]): boolean {
  const firstSeen = parseTime(group.firstSeen);
  const lastSeen = parseTime(group.lastSeen);
  if (!Number.isFinite(firstSeen) || !Number.isFinite(lastSeen)) {
    return false;
  }

  return spikes.some((spike) => {
    if (spike.kind !== "error_spike") {
      return false;
    }
    const start = parseTime(spike.bucketStart);
    const end = parseTime(spike.bucketEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return false;
    }
    return lastSeen >= start && firstSeen <= end;
  });
}

/**
 * Rank error groups by question-term matches first, then recurrence, severity,
 * and overlap with detected error spikes. Returns a bounded list.
 */
export function selectRelevantErrorGroups(
  groups: ErrorGroupSummary[],
  questionTerms: string[],
  spikes: Spike[] = [],
  maxGroups = MAX_RELEVANT_ERROR_GROUPS
): ErrorGroupSummary[] {
  const scored = groups.map((group) => {
    const message = group.message.toLowerCase();
    let score = 0;
    for (const term of questionTerms) {
      if (message.includes(term)) {
        score += 8;
      }
    }
    score += Math.min(8, Math.log2(group.count + 1) * 2);
    score += severityBonus(group.level);
    if (groupOverlapsSpike(group, spikes)) {
      score += 2;
    }
    return { group, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.group.count !== a.group.count) return b.group.count - a.group.count;
    const lastSeenDiff =
      parseTime(b.group.lastSeen) - parseTime(a.group.lastSeen);
    if (lastSeenDiff !== 0 && Number.isFinite(lastSeenDiff)) {
      return lastSeenDiff;
    }
    return a.group.fingerprint.localeCompare(b.group.fingerprint);
  });

  return scored.slice(0, maxGroups).map((entry) => entry.group);
}

function spikeTimelineText(
  spike: Spike,
  timeline: TimelineEvent[]
): string {
  return timeline
    .filter((item) => item.timestamp === spike.bucketStart)
    .map((item) => `${item.title} ${item.description} ${item.message ?? ""}`)
    .join(" ")
    .toLowerCase();
}

/**
 * Rank spikes by relevance to the question (including matching timeline
 * descriptions), preferring error spikes and larger relative jumps.
 */
export function selectRelevantSpikes(
  spikes: Spike[],
  questionTerms: string[],
  timeline: TimelineEvent[] = [],
  maxSpikes = MAX_SPIKE_WINDOWS
): Spike[] {
  const scored = spikes.map((spike) => {
    const text = `${spike.kind.replace("_", " ")} ${spikeTimelineText(spike, timeline)}`;
    let score = spike.kind === "error_spike" ? 6 : 2;
    for (const term of questionTerms) {
      if (text.includes(term)) {
        score += 3;
      }
    }
    score += Math.min(4, Math.log2(spike.count + 1));
    if (spike.ratio !== null) {
      score += Math.min(4, Math.log2(spike.ratio + 1));
    }
    return { spike, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.spike.count !== a.spike.count) return b.spike.count - a.spike.count;
    const timeDiff =
      parseTime(a.spike.bucketStart) - parseTime(b.spike.bucketStart);
    if (timeDiff !== 0 && Number.isFinite(timeDiff)) {
      return timeDiff;
    }
    return a.spike.kind.localeCompare(b.spike.kind);
  });

  return scored.slice(0, maxSpikes).map((entry) => entry.spike);
}

function boundString(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function boundJsonValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return boundString(value, 200);
  }
  if (Array.isArray(value)) {
    if (depth >= 2) {
      return `[${value.length} items]`;
    }
    return value.slice(0, 5).map((item) => boundJsonValue(item, depth + 1));
  }
  if (typeof value === "object") {
    if (depth >= 2) {
      return "[object]";
    }
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>
    ).slice(0, 12)) {
      result[boundString(key, 64)] = boundJsonValue(nested, depth + 1);
    }
    return result;
  }
  return String(value);
}

function boundMetadata(
  metadata: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }

  let bounded: Record<string, unknown>;
  try {
    bounded = boundJsonValue(metadata, 0) as Record<string, unknown>;
  } catch {
    return {};
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(bounded);
  } catch {
    return {};
  }

  if (serialized.length <= MAX_EVIDENCE_METADATA_CHARS) {
    return bounded;
  }

  const prefix = '{"truncated":"';
  const suffix = '"}';
  const available = Math.max(
    0,
    MAX_EVIDENCE_METADATA_CHARS - prefix.length - suffix.length - 1
  );
  return {
    truncated: `${serialized.slice(0, available)}…`,
  };
}

export function toEvidenceEvent(raw: RawEvidenceEvent): EvidenceEvent {
  const timestamp =
    raw.timestamp instanceof Date
      ? raw.timestamp.toISOString()
      : new Date(raw.timestamp).toISOString();

  return {
    id: raw.id,
    timestamp,
    level: raw.level,
    service: raw.service
      ? boundString(raw.service, MAX_EVIDENCE_SERVICE_CHARS)
      : null,
    message: boundString(raw.message ?? "", MAX_EVIDENCE_MESSAGE_CHARS),
    metadata: boundMetadata(raw.metadata),
  };
}

export interface EvidenceBounds {
  maxEvents: number;
  maxChars: number;
}

export const DEFAULT_EVIDENCE_BOUNDS: EvidenceBounds = {
  maxEvents: MAX_EVIDENCE_EVENTS,
  maxChars: MAX_EVIDENCE_CONTEXT_CHARS,
};

function serializedEvidenceLength(events: EvidenceEvent[]): number {
  return JSON.stringify(events).length;
}

/**
 * Deduplicate candidates in priority order and enforce both the event-count
 * and serialized-context budgets. The caller supplies candidates already
 * ordered from most relevant to least relevant.
 */
export function buildBoundedEvidence(
  candidates: RawEvidenceEvent[],
  bounds: EvidenceBounds = DEFAULT_EVIDENCE_BOUNDS
): EvidenceEvent[] {
  const selected: EvidenceEvent[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (selected.length >= bounds.maxEvents) {
      break;
    }
    if (!candidate.id || seen.has(candidate.id)) {
      continue;
    }

    let evidence: EvidenceEvent;
    try {
      evidence = toEvidenceEvent(candidate);
    } catch {
      continue;
    }

    const next = [...selected, evidence];
    if (serializedEvidenceLength(next) > bounds.maxChars) {
      continue;
    }

    selected.push(evidence);
    seen.add(evidence.id);
  }

  return selected;
}
