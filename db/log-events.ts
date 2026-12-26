import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import db from "@/db/dbClient";
import { getInvestigationViewForWorkspace } from "@/db/investigations";
import { logEvents } from "@/db/schema";
import type {
  LogEventDto,
  LogEventQuery,
  LogEventsPageDto,
  LogEventSort,
} from "@/lib/log-events";
import type { LogLevel } from "@/lib/log-parser";

/**
 * Ordering is selected from a closed set of validated sort modes. Raw client
 * input is never interpolated into SQL ordering.
 */
function buildLogEventOrderBy(sort: LogEventSort) {
  switch (sort) {
    case "oldest":
      return [asc(logEvents.timestamp), asc(logEvents.id)];
    case "severity":
      return [
        sql`case ${logEvents.level}
          when 'FATAL' then 0
          when 'ERROR' then 1
          when 'WARN' then 2
          when 'INFO' then 3
          when 'DEBUG' then 4
          else 5
        end`,
        desc(logEvents.timestamp),
        desc(logEvents.id),
      ];
    case "newest":
    default:
      return [desc(logEvents.timestamp), desc(logEvents.id)];
  }
}

function buildLogEventConditions(uploadId: string, query: LogEventQuery): SQL[] {
  const conditions: SQL[] = [eq(logEvents.uploadId, uploadId)];

  if (query.levels.length > 0) {
    conditions.push(inArray(logEvents.level, query.levels));
  }

  if (query.search) {
    const needle = query.search.toLowerCase();
    conditions.push(
      sql`(position(${needle} in lower(${logEvents.message})) > 0 or position(${needle} in lower(coalesce(${logEvents.service}, ''))) > 0)`
    );
  }

  if (query.from) {
    conditions.push(gte(logEvents.timestamp, query.from));
  }

  if (query.to) {
    conditions.push(lte(logEvents.timestamp, query.to));
  }

  return conditions;
}

export interface LogEventPageResult {
  items: LogEventDto[];
  total: number;
}

export async function listLogEventsForUpload(
  uploadId: string,
  query: LogEventQuery
): Promise<LogEventPageResult> {
  const where = and(...buildLogEventConditions(uploadId, query));
  const offset = (query.page - 1) * query.pageSize;

  const [countRows, rows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(logEvents)
      .where(where),
    db
      .select({
        id: logEvents.id,
        timestamp: logEvents.timestamp,
        level: logEvents.level,
        service: logEvents.service,
        message: logEvents.message,
        metadata: logEvents.metadata,
        fingerprint: logEvents.fingerprint,
      })
      .from(logEvents)
      .where(where)
      .orderBy(...buildLogEventOrderBy(query.sort))
      .limit(query.pageSize)
      .offset(offset),
  ]);

  const total = Number(countRows[0]?.total ?? 0);
  const items: LogEventDto[] = rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp.toISOString(),
    level: row.level as LogLevel,
    service: row.service,
    message: row.message,
    metadata: row.metadata ?? {},
    fingerprint: row.fingerprint,
  }));

  return { items, total };
}

/**
 * Workspace-scoped, paginated log events from the active upload snapshot only.
 * Returns null when the investigation does not exist in the workspace and an
 * empty page when there is no active upload or no matching events.
 */
export async function getInvestigationLogEventsForWorkspace(
  workspaceId: string,
  investigationId: string,
  query: LogEventQuery
): Promise<LogEventsPageDto | null> {
  const view = await getInvestigationViewForWorkspace(
    workspaceId,
    investigationId
  );
  if (!view) {
    return null;
  }

  const activeUploadId = view.activeUpload?.id ?? null;
  if (!activeUploadId) {
    return {
      investigationId,
      activeUploadId: null,
      items: [],
      page: query.page,
      pageSize: query.pageSize,
      sort: query.sort,
      total: 0,
      totalPages: 0,
      hasNextPage: false,
      hasPreviousPage: false,
    };
  }

  const { items, total } = await listLogEventsForUpload(activeUploadId, query);
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);

  return {
    investigationId,
    activeUploadId,
    items,
    page: query.page,
    pageSize: query.pageSize,
    sort: query.sort,
    total,
    totalPages,
    hasNextPage: query.page < totalPages,
    hasPreviousPage: query.page > 1,
  };
}
