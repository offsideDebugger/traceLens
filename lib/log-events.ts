import type { LogLevel } from "@/lib/log-parser";

export const LOG_LEVEL_VALUES = [
  "TRACE",
  "DEBUG",
  "INFO",
  "WARN",
  "ERROR",
  "FATAL",
] as const satisfies readonly LogLevel[];

export const DEFAULT_LOG_EVENTS_PAGE_SIZE = 25;
export const MAX_LOG_EVENTS_PAGE_SIZE = 100;
export const MAX_LOG_EVENT_SEARCH_LENGTH = 200;

export const LOG_EVENT_SORT_VALUES = [
  "newest",
  "oldest",
  "severity",
] as const;

export type LogEventSort = (typeof LOG_EVENT_SORT_VALUES)[number];

export const DEFAULT_LOG_EVENT_SORT: LogEventSort = "newest";

export interface LogEventDto {
  id: string;
  timestamp: string;
  level: LogLevel;
  service: string | null;
  message: string;
  metadata: Record<string, unknown>;
  fingerprint: string | null;
}

export interface LogEventsPageDto {
  investigationId: string;
  activeUploadId: string | null;
  items: LogEventDto[];
  page: number;
  pageSize: number;
  sort: LogEventSort;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface LogEventQuery {
  page: number;
  pageSize: number;
  sort: LogEventSort;
  levels: LogLevel[];
  search: string | null;
  from: Date | null;
  to: Date | null;
}
