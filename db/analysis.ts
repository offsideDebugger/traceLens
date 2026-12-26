import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import db from "@/db/dbClient";
import { getInvestigationViewForWorkspace } from "@/db/investigations";
import { logEvents } from "@/db/schema";
import { ERROR_LOG_LEVELS } from "@/lib/error-fingerprint";
import {
  alignBucketStart,
  buildIncidentTimeline,
  buildSpikes,
  buildTimeBuckets,
  chooseBucketSeconds,
  createEmptyAnalysis,
  type BucketCountRow,
  type ErrorGroupSummary,
  type InvestigationAnalysisDto,
} from "@/lib/log-analysis";
import type { LogLevel } from "@/lib/log-parser";

export interface LogEventRange {
  totalEvents: number;
  errorEvents: number;
  firstEventAt: Date | null;
  lastEventAt: Date | null;
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function toInt(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }
  return Math.trunc(parsed);
}

function errorLevelFilter() {
  return sql`${logEvents.level} in ('ERROR', 'FATAL')`;
}

export async function getLogEventRangeForUpload(
  uploadId: string
): Promise<LogEventRange> {
  const [row] = await db
    .select({
      totalEvents: sql<number>`count(*)::int`,
      errorEvents: sql<number>`count(*) filter (where ${errorLevelFilter()})::int`,
      firstEventAt: sql<unknown>`min(${logEvents.timestamp})`,
      lastEventAt: sql<unknown>`max(${logEvents.timestamp})`,
    })
    .from(logEvents)
    .where(
      and(eq(logEvents.uploadId, uploadId), isNotNull(logEvents.timestamp))
    );

  return {
    totalEvents: toInt(row?.totalEvents),
    errorEvents: toInt(row?.errorEvents),
    firstEventAt: toDate(row?.firstEventAt),
    lastEventAt: toDate(row?.lastEventAt),
  };
}

export async function getErrorGroupsForUpload(
  uploadId: string
): Promise<ErrorGroupSummary[]> {
  const rows = await db
    .select({
      fingerprint: sql<string>`max(${logEvents.fingerprint})`,
      message: sql<string>`(array_agg(${logEvents.message} order by ${logEvents.timestamp} asc, ${logEvents.id} asc))[1]`,
      level: logEvents.level,
      count: sql<number>`count(*)::int`,
      firstSeen: sql<unknown>`min(${logEvents.timestamp})`,
      lastSeen: sql<unknown>`max(${logEvents.timestamp})`,
    })
    .from(logEvents)
    .where(
      and(
        eq(logEvents.uploadId, uploadId),
        isNotNull(logEvents.fingerprint),
        inArray(logEvents.level, [...ERROR_LOG_LEVELS])
      )
    )
    .groupBy(logEvents.fingerprint, logEvents.level)
    .orderBy(
      sql`count(*) desc`,
      sql`max(${logEvents.timestamp}) desc`,
      sql`max(${logEvents.fingerprint}) asc`
    );

  const groups: ErrorGroupSummary[] = [];
  for (const row of rows) {
    const firstSeen = toDate(row.firstSeen);
    const lastSeen = toDate(row.lastSeen);
    const count = toInt(row.count);

    if (!row.fingerprint || !firstSeen || !lastSeen || count === 0) {
      continue;
    }

    groups.push({
      fingerprint: row.fingerprint,
      message: typeof row.message === "string" ? row.message : "",
      level: row.level as LogLevel,
      count,
      firstSeen: firstSeen.toISOString(),
      lastSeen: lastSeen.toISOString(),
    });
  }

  return groups;
}

export async function getBucketCountsForUpload(
  uploadId: string,
  rangeStart: Date,
  bucketSeconds: number
): Promise<BucketCountRow[]> {
  const startEpochSeconds = rangeStart.getTime() / 1000;
  const bucketIndex = sql<number>`floor((extract(epoch from ${logEvents.timestamp}) - ${startEpochSeconds}) / ${bucketSeconds})::int`;

  const rows = await db
    .select({
      bucketIndex,
      totalEvents: sql<number>`count(*)::int`,
      errorEvents: sql<number>`count(*) filter (where ${errorLevelFilter()})::int`,
    })
    .from(logEvents)
    .where(
      and(eq(logEvents.uploadId, uploadId), isNotNull(logEvents.timestamp))
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  return rows
    .map((row) => ({
      bucketIndex: toInt(row.bucketIndex),
      totalEvents: toInt(row.totalEvents),
      errorEvents: toInt(row.errorEvents),
    }))
    .filter((row) => row.totalEvents > 0);
}

/**
 * Workspace-scoped analysis of the investigation's active upload snapshot.
 * Returns null when the investigation does not exist in the workspace; returns
 * an empty analysis when there is no active upload yet.
 */
export async function getInvestigationAnalysisForWorkspace(
  workspaceId: string,
  investigationId: string
): Promise<InvestigationAnalysisDto | null> {
  const view = await getInvestigationViewForWorkspace(
    workspaceId,
    investigationId
  );
  if (!view) {
    return null;
  }

  const activeUploadId = view.activeUpload?.id ?? null;
  if (!activeUploadId) {
    return createEmptyAnalysis(investigationId);
  }

  const range = await getLogEventRangeForUpload(activeUploadId);
  if (
    range.totalEvents === 0 ||
    !range.firstEventAt ||
    !range.lastEventAt
  ) {
    return createEmptyAnalysis(investigationId, activeUploadId);
  }

  const rangeMs = range.lastEventAt.getTime() - range.firstEventAt.getTime();
  const bucketSeconds = chooseBucketSeconds(rangeMs);
  const alignedStart = alignBucketStart(range.firstEventAt, bucketSeconds);

  const [errorGroups, bucketRows] = await Promise.all([
    getErrorGroupsForUpload(activeUploadId),
    getBucketCountsForUpload(activeUploadId, alignedStart, bucketSeconds),
  ]);

  const buckets = buildTimeBuckets(
    alignedStart,
    range.lastEventAt,
    bucketSeconds,
    bucketRows
  );
  const spikes = buildSpikes(buckets);
  const timeline = buildIncidentTimeline(errorGroups, spikes);

  return {
    investigationId,
    activeUploadId,
    totalEvents: range.totalEvents,
    errorEvents: range.errorEvents,
    firstEventAt: range.firstEventAt.toISOString(),
    lastEventAt: range.lastEventAt.toISOString(),
    bucketSeconds,
    errorGroups,
    timeDistribution: { bucketSeconds, buckets },
    spikes,
    timeline,
  };
}
