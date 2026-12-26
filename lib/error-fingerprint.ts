import { createHash } from "node:crypto";
import type { LogLevel } from "@/lib/log-parser";

export const ERROR_LOG_LEVELS = ["ERROR", "FATAL"] as const;

export function isErrorLogLevel(level: string): boolean {
  return level === "ERROR" || level === "FATAL";
}

export interface FingerprintableEvent {
  level: LogLevel | string;
  message: string | null | undefined;
  metadata?: Record<string, unknown> | null;
}

const FINGERPRINT_VERSION = 1;
const MAX_STACK_LINES = 8;
const MAX_STACK_LENGTH = 1000;

function normalizeText(value: string): string {
  let text = value.replace(/\r\n?/g, "\n");

  // ISO timestamps and dates before numeric normalization.
  text = text.replace(
    /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/gi,
    "<timestamp>"
  );
  text = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<timestamp>");

  // UUIDs, emails, URLs, IPs, and long hex identifiers.
  text = text.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi,
    "<uuid>"
  );
  text = text.replace(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    "<email>"
  );
  text = text.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, "<url>");
  text = text.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>");
  text = text.replace(/\b[0-9a-f]{16,}\b/gi, "<hex>");

  // Prefixed identifiers such as req-abc123, user_42, trace:xyz.
  text = text.replace(
    /\b(?:request|req|user|order|session|trace|span|job|task|account|tenant|correlation|transaction|tx|id)[-_#:=][A-Za-z0-9][A-Za-z0-9_-]{2,}\b/gi,
    "<id>"
  );

  // Remaining numeric values (counts, durations, status codes, ports, etc.).
  // Allow a trailing unit (e.g. 250ms) while leaving numbers embedded in words
  // such as v2 untouched.
  text = text.replace(/(?<![A-Za-z_])\d+(?:\.\d+)?/g, "<num>");

  return text.replace(/[ \t]+/g, " ").trim();
}

function readStackFromRecord(
  record: Record<string, unknown> | null | undefined,
  depth = 0
): string | null {
  if (!record || depth > 2) {
    return null;
  }

  for (const key of ["stack", "stackTrace", "stack_trace", "stacktrace"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  for (const key of ["error", "exception", "cause"]) {
    const value = record[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested = readStackFromRecord(
        value as Record<string, unknown>,
        depth + 1
      );
      if (nested) {
        return nested;
      }
    }
  }

  return null;
}

function normalizeStack(stack: string): string | null {
  const lines = stack
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => normalizeText(line))
    .filter((line) => line.length > 0)
    .slice(0, MAX_STACK_LINES);

  if (lines.length === 0) {
    return null;
  }

  const joined = lines.join("\n");
  return joined.slice(0, MAX_STACK_LENGTH);
}

export interface NormalizedFingerprintInput {
  level: string;
  message: string;
  stack: string | null;
}

/**
 * Extract and normalize the parts of an error event that are stable across
 * occurrences. IDs, UUIDs, timestamps, emails, URLs, IPs, and numbers become
 * placeholders so equivalent failures hash to the same value.
 */
export function normalizeFingerprintInput(
  event: FingerprintableEvent
): NormalizedFingerprintInput {
  const level =
    typeof event.level === "string" && event.level.trim()
      ? event.level.trim().toUpperCase()
      : "INFO";

  const rawMessage =
    typeof event.message === "string" ? event.message : "";
  const normalizedLines = rawMessage
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => normalizeText(line));

  const firstLine = normalizedLines.find((line) => line.length > 0) ?? "";
  const inlineStack = normalizedLines.slice(1).filter(Boolean).join("\n");
  const metadataStack = readStackFromRecord(event.metadata ?? null);
  const stackSource = metadataStack ?? (inlineStack || null);
  const stack = stackSource ? normalizeStack(stackSource) : null;

  return {
    level,
    message: firstLine || "<empty>",
    stack,
  };
}

/**
 * Deterministic error fingerprint. Includes severity, normalized message, and
 * normalized stack trace (when available) so different errors or different
 * call sites do not collapse into one group.
 */
export function computeLogFingerprint(event: FingerprintableEvent): string {
  const normalized = normalizeFingerprintInput(event);
  const payload = JSON.stringify({
    v: FINGERPRINT_VERSION,
    level: normalized.level,
    message: normalized.message,
    stack: normalized.stack,
  });

  return createHash("sha256").update(payload).digest("hex");
}
