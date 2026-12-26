import { and, asc, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import db from "@/db/dbClient";
import { getInvestigationAnalysisForWorkspace } from "@/db/analysis";
import { logEvents } from "@/db/schema";
import {
  buildBoundedEvidence,
  extractQuestionTerms,
  MAX_EVENTS_PER_ERROR_GROUP,
  MAX_EVENTS_PER_SPIKE_WINDOW,
  MAX_EVIDENCE_EVENTS,
  MAX_QUESTION_EVENTS,
  selectRelevantErrorGroups,
  selectRelevantSpikes,
  type EvidenceEvent,
  type RawEvidenceEvent,
} from "@/lib/evidence-selection";
import type { InvestigationAnalysisDto } from "@/lib/log-analysis";
import type { LogLevel } from "@/lib/log-parser";

export interface EvidenceSelectionResult {
  analysis: InvestigationAnalysisDto;
  evidence: EvidenceEvent[];
  questionTerms: string[];
}

const eventColumns = {
  id: logEvents.id,
  timestamp: logEvents.timestamp,
  level: logEvents.level,
  service: logEvents.service,
  message: logEvents.message,
  metadata: logEvents.metadata,
};

function severityOrder() {
  return sql`case ${logEvents.level}
    when 'FATAL' then 0
    when 'ERROR' then 1
    when 'WARN' then 2
    when 'INFO' then 3
    when 'DEBUG' then 4
    else 5
  end`;
}

function toRawEvents(
  rows: {
    id: string;
    timestamp: Date;
    level: string;
    service: string | null;
    message: string;
    metadata: Record<string, unknown>;
  }[]
): RawEvidenceEvent[] {
  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp,
    level: row.level as LogLevel,
    service: row.service,
    message: row.message,
    metadata: row.metadata,
  }));
}

export async function getEventsForFingerprints(
  uploadId: string,
  fingerprints: string[],
  limitPerFingerprint = MAX_EVENTS_PER_ERROR_GROUP
): Promise<RawEvidenceEvent[]> {
  if (fingerprints.length === 0) {
    return [];
  }

  const groups = await Promise.all(
    fingerprints.map((fingerprint) =>
      db
        .select(eventColumns)
        .from(logEvents)
        .where(
          and(
            eq(logEvents.uploadId, uploadId),
            eq(logEvents.fingerprint, fingerprint)
          )
        )
        .orderBy(desc(logEvents.timestamp), asc(logEvents.id))
        .limit(limitPerFingerprint)
    )
  );

  return groups.flatMap(toRawEvents);
}

export async function getEventsInTimeWindow(
  uploadId: string,
  windowStart: string,
  windowEnd: string,
  limit = MAX_EVENTS_PER_SPIKE_WINDOW
): Promise<RawEvidenceEvent[]> {
  const start = new Date(windowStart);
  const end = new Date(windowEnd);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return [];
  }

  const rows = await db
    .select(eventColumns)
    .from(logEvents)
    .where(
      and(
        eq(logEvents.uploadId, uploadId),
        gte(logEvents.timestamp, start),
        lt(logEvents.timestamp, end)
      )
    )
    .orderBy(severityOrder(), asc(logEvents.timestamp), asc(logEvents.id))
    .limit(limit);

  return toRawEvents(rows);
}

export async function findEventsMatchingTerms(
  uploadId: string,
  terms: string[],
  limit = MAX_QUESTION_EVENTS
): Promise<RawEvidenceEvent[]> {
  if (terms.length === 0) {
    return [];
  }

  const termConditions = terms.flatMap((term) => {
    const lowered = term.toLowerCase();
    return [
      sql`position(${lowered} in lower(${logEvents.message})) > 0`,
      sql`position(${lowered} in lower(coalesce(${logEvents.service}, ''))) > 0`,
    ];
  });

  const rows = await db
    .select(eventColumns)
    .from(logEvents)
    .where(and(eq(logEvents.uploadId, uploadId), or(...termConditions)))
    .orderBy(severityOrder(), desc(logEvents.timestamp), asc(logEvents.id))
    .limit(limit);

  return toRawEvents(rows);
}

export async function getFallbackEvidenceEvents(
  uploadId: string,
  limit = MAX_EVIDENCE_EVENTS
): Promise<RawEvidenceEvent[]> {
  const rows = await db
    .select(eventColumns)
    .from(logEvents)
    .where(eq(logEvents.uploadId, uploadId))
    .orderBy(severityOrder(), desc(logEvents.timestamp), asc(logEvents.id))
    .limit(limit);

  return toRawEvents(rows);
}

/**
 * Selects a bounded, priority-ordered evidence set from the active upload only.
 * Relevant error groups, spike windows, and question-keyword events are
 * gathered before high-severity/recent fallback events. Returns null when the
 * investigation is unknown in the workspace.
 */
export async function selectEvidenceForInvestigation(
  workspaceId: string,
  investigationId: string,
  question: string
): Promise<EvidenceSelectionResult | null> {
  const analysis = await getInvestigationAnalysisForWorkspace(
    workspaceId,
    investigationId
  );
  if (!analysis) {
    return null;
  }

  const questionTerms = extractQuestionTerms(question);
  const uploadId = analysis.activeUploadId;
  if (!uploadId || analysis.totalEvents === 0) {
    return { analysis, evidence: [], questionTerms };
  }

  const relevantGroups = selectRelevantErrorGroups(
    analysis.errorGroups,
    questionTerms,
    analysis.spikes
  );
  const relevantSpikes = selectRelevantSpikes(
    analysis.spikes,
    questionTerms,
    analysis.timeline
  );

  const [groupEvents, spikeEventGroups, keywordEvents] = await Promise.all([
    getEventsForFingerprints(
      uploadId,
      relevantGroups.map((group) => group.fingerprint)
    ),
    Promise.all(
      relevantSpikes.map((spike) =>
        getEventsInTimeWindow(uploadId, spike.bucketStart, spike.bucketEnd)
      )
    ),
    findEventsMatchingTerms(uploadId, questionTerms),
  ]);

  const candidates: RawEvidenceEvent[] = [
    ...groupEvents,
    ...spikeEventGroups.flat(),
    ...keywordEvents,
  ];

  if (candidates.length < MAX_EVIDENCE_EVENTS) {
    const fallbackEvents = await getFallbackEvidenceEvents(uploadId);
    candidates.push(...fallbackEvents);
  }

  return {
    analysis,
    evidence: buildBoundedEvidence(candidates),
    questionTerms,
  };
}
