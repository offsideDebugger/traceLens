import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";

export const LOG_LEVELS = [
  "TRACE",
  "DEBUG",
  "INFO",
  "WARN",
  "ERROR",
  "FATAL",
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface ParsedLogEvent {
  timestamp: Date;
  level: LogLevel;
  service: string | null;
  message: string;
  metadata: Record<string, unknown>;
}

export interface ParseStats {
  totalLines: number;
  validEvents: number;
  malformedLines: number;
  skippedBlankLines: number;
}

export type ParseLineResult =
  | { ok: true; event: ParsedLogEvent }
  | { ok: false; error: string };

export class NoValidLogEventsError extends Error {
  readonly stats: ParseStats;

  constructor(stats: ParseStats) {
    super("File contains no valid log events");
    this.name = "NoValidLogEventsError";
    this.stats = stats;
  }
}

const LEVEL_ALIASES: Record<string, LogLevel> = {
  TRACE: "TRACE",
  VERBOSE: "TRACE",
  DEBUG: "DEBUG",
  INFO: "INFO",
  INFORMATION: "INFO",
  NOTICE: "INFO",
  WARN: "WARN",
  WARNING: "WARN",
  ERROR: "ERROR",
  ERR: "ERROR",
  SEVERE: "ERROR",
  FATAL: "FATAL",
  CRITICAL: "FATAL",
  CRIT: "FATAL",
  ALERT: "FATAL",
  EMERGENCY: "FATAL",
};

const NUMERIC_LEVELS: Record<number, LogLevel> = {
  10: "TRACE",
  20: "DEBUG",
  30: "INFO",
  40: "WARN",
  50: "ERROR",
  60: "FATAL",
};

const KNOWN_FIELDS = new Set([
  "timestamp",
  "level",
  "service",
  "message",
  "requestId",
  "route",
  "statusCode",
  "metadata",
]);

const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function normalizeLevel(value: unknown): LogLevel | null {
  if (value === undefined || value === null) {
    return "INFO";
  }

  if (typeof value === "number") {
    return NUMERIC_LEVELS[value] ?? null;
  }

  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim().toUpperCase();
  if (!trimmed) {
    return "INFO";
  }

  return LEVEL_ALIASES[trimmed] ?? null;
}

function parseEpoch(value: number): Date | null {
  if (!Number.isFinite(value)) {
    return null;
  }

  // Values below 1e11 are treated as epoch seconds; larger values as ms.
  const milliseconds = Math.abs(value) < 1e11 ? value * 1000 : value;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseTimestamp(value: unknown): Date | null {
  if (typeof value === "number") {
    return parseEpoch(value);
  }

  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return parseEpoch(Number(trimmed));
  }

  const match = ISO_TIMESTAMP_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  // JS Date silently rolls invalid calendar dates (e.g. Feb 30) forward.
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  let normalized = `${match[1]}-${match[2]}-${match[3]}`;

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;

    if (hour > 23 || minute > 59 || second > 59) {
      return null;
    }

    const milliseconds =
      match[7] !== undefined ? match[7].padEnd(3, "0").slice(0, 3) : null;

    let timezone = match[8] ?? "";
    if (/^[+-]\d{4}$/.test(timezone)) {
      timezone = `${timezone.slice(0, 3)}:${timezone.slice(3)}`;
    }

    normalized += `T${match[4]}:${match[5]}:${match[6] ?? "00"}`;
    if (milliseconds !== null) {
      normalized += `.${milliseconds}`;
    }
    normalized += timezone;
  }

  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function optionalString(maxLength: number) {
  return z.preprocess((value) => {
    if (value === undefined || value === null) {
      return undefined;
    }

    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed ? trimmed.slice(0, maxLength) : undefined;
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value).slice(0, maxLength);
    }

    return value;
  }, z.string().max(maxLength).optional());
}

const rawLogEventSchema = z
  .object({
    timestamp: z
      .union([z.string(), z.number()])
      .nullable()
      .optional()
      .transform((value, ctx) => {
        const parsed = parseTimestamp(value);
        if (!parsed) {
          ctx.addIssue({
            code: "custom",
            message: "Invalid or missing timestamp",
          });
          return z.NEVER;
        }
        return parsed;
      }),
    level: z
      .union([z.string(), z.number()])
      .nullable()
      .optional()
      .transform((value, ctx) => {
        const parsed = normalizeLevel(value);
        if (!parsed) {
          ctx.addIssue({ code: "custom", message: "Invalid log level" });
          return z.NEVER;
        }
        return parsed;
      }),
    service: optionalString(255),
    message: z.string(),
    requestId: optionalString(255),
    route: optionalString(1000),
    statusCode: z.preprocess(
      (value) => {
        if (value === undefined || value === null || value === "") {
          return undefined;
        }
        if (typeof value === "string" && /^\d{1,3}$/.test(value.trim())) {
          return Number(value.trim());
        }
        return value;
      },
      z.number().int().min(100).max(599).optional()
    ),
    metadata: z.preprocess((value) => {
      if (value === undefined || value === null) {
        return {};
      }
      return value;
    }, z.record(z.string(), z.unknown())),
  })
  .passthrough();

function formatParseError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/**
 * Validate and normalise a single JSONL line. Pure and reusable; does not
 * depend on the queue or database layers.
 */
export function parseLogLine(line: string): ParseLineResult {
  const trimmed = line.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty line" };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Line is not valid JSON" };
  }

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Log event must be a JSON object" };
  }

  const result = rawLogEventSchema.safeParse(raw);
  if (!result.success) {
    return { ok: false, error: formatParseError(result.error) };
  }

  const data = result.data;
  const metadata: Record<string, unknown> = { ...data.metadata };

  if (data.requestId !== undefined) {
    metadata.requestId = data.requestId;
  }
  if (data.route !== undefined) {
    metadata.route = data.route;
  }
  if (data.statusCode !== undefined) {
    metadata.statusCode = data.statusCode;
  }

  for (const [key, value] of Object.entries(data)) {
    if (KNOWN_FIELDS.has(key)) {
      continue;
    }
    if (value !== undefined) {
      metadata[key] = value;
    }
  }

  return {
    ok: true,
    event: {
      timestamp: data.timestamp,
      level: data.level,
      service: data.service ?? null,
      message: data.message,
      metadata,
    },
  };
}

export interface ParseJsonlOptions {
  batchSize?: number;
  onBatch: (events: ParsedLogEvent[]) => Promise<void> | void;
}

async function parseLines(
  lines: AsyncIterable<string> | Iterable<string>,
  options: ParseJsonlOptions
): Promise<ParseStats> {
  const batchSize = Math.max(1, options.batchSize ?? 500);
  const stats: ParseStats = {
    totalLines: 0,
    validEvents: 0,
    malformedLines: 0,
    skippedBlankLines: 0,
  };

  let batch: ParsedLogEvent[] = [];

  async function flushBatch(): Promise<void> {
    if (batch.length === 0) {
      return;
    }
    const toPersist = batch;
    batch = [];
    await options.onBatch(toPersist);
  }

  for await (const line of lines) {
    if (line.trim() === "") {
      stats.skippedBlankLines += 1;
      continue;
    }

    stats.totalLines += 1;
    const parsed = parseLogLine(line);

    if (!parsed.ok) {
      stats.malformedLines += 1;
      continue;
    }

    stats.validEvents += 1;
    batch.push(parsed.event);

    if (batch.length >= batchSize) {
      await flushBatch();
    }
  }

  await flushBatch();

  if (stats.validEvents === 0) {
    throw new NoValidLogEventsError(stats);
  }

  return stats;
}

/**
 * Stream a JSONL file line-by-line, invoking onBatch with batches of valid
 * events. Malformed lines are counted and skipped. Files with no valid events
 * throw NoValidLogEventsError.
 */
export async function parseJsonlFile(
  filePath: string,
  options: ParseJsonlOptions
): Promise<ParseStats> {
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });

  try {
    return await parseLines(reader, options);
  } finally {
    reader.close();
    stream.destroy();
  }
}

/**
 * Convenience helper for tests and small in-memory payloads. The worker uses
 * parseJsonlFile so large files are never loaded into memory at once.
 */
export async function parseJsonlContent(
  content: string,
  options?: Omit<ParseJsonlOptions, "onBatch"> & {
    onBatch?: ParseJsonlOptions["onBatch"];
  }
): Promise<{ events: ParsedLogEvent[]; stats: ParseStats }> {
  const events: ParsedLogEvent[] = [];

  const stats = await parseLines(content.split(/\r\n|\n|\r/), {
    batchSize: options?.batchSize ?? 500,
    onBatch: async (batch) => {
      events.push(...batch);
      if (options?.onBatch) {
        await options.onBatch(batch);
      }
    },
  });

  return { events, stats };
}
