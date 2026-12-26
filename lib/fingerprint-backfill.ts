import { and, asc, gt, inArray, isNull, sql } from "drizzle-orm";
import db from "@/db/dbClient";
import { logEvents } from "@/db/schema";
import {
  computeLogFingerprint,
  ERROR_LOG_LEVELS,
} from "@/lib/error-fingerprint";

export interface FingerprintBackfillOptions {
  batchSize?: number;
  onBatch?: (info: { scanned: number; updated: number }) => void;
}

export interface FingerprintBackfillResult {
  scanned: number;
  updated: number;
}

const DEFAULT_BATCH_SIZE = 500;

/**
 * Backfills `log_events.fingerprint` for legacy ERROR/FATAL rows where it is
 * NULL, using the same deterministic normalization as ingestion. Safe to run
 * repeatedly and alongside ingestion: only NULL rows are updated, non-error
 * rows are untouched, and batches use a keyset cursor over `id` so the pass
 * always terminates even if some rows are modified concurrently.
 */
export async function backfillMissingErrorFingerprints(
  options: FingerprintBackfillOptions = {}
): Promise<FingerprintBackfillResult> {
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
  const totals: FingerprintBackfillResult = { scanned: 0, updated: 0 };
  let cursor: string | null = null;

  while (true) {
    const conditions = [
      inArray(logEvents.level, [...ERROR_LOG_LEVELS]),
      isNull(logEvents.fingerprint),
    ];
    if (cursor) {
      conditions.push(gt(logEvents.id, cursor));
    }

    const rows = await db
      .select({
        id: logEvents.id,
        level: logEvents.level,
        message: logEvents.message,
        metadata: logEvents.metadata,
      })
      .from(logEvents)
      .where(and(...conditions))
      .orderBy(asc(logEvents.id))
      .limit(batchSize);

    if (rows.length === 0) {
      break;
    }

    totals.scanned += rows.length;
    cursor = rows[rows.length - 1]?.id ?? cursor;

    const idsByFingerprint = new Map<string, string[]>();
    for (const row of rows) {
      const fingerprint = computeLogFingerprint({
        level: row.level,
        message: row.message,
        metadata: row.metadata,
      });
      const existing = idsByFingerprint.get(fingerprint);
      if (existing) {
        existing.push(row.id);
      } else {
        idsByFingerprint.set(fingerprint, [row.id]);
      }
    }

    let batchUpdated = 0;
    await db.transaction(async (tx) => {
      for (const [fingerprint, ids] of idsByFingerprint) {
        const updated = await tx
          .update(logEvents)
          .set({ fingerprint })
          .where(
            and(
              inArray(logEvents.id, ids),
              isNull(logEvents.fingerprint),
              inArray(logEvents.level, [...ERROR_LOG_LEVELS])
            )
          )
          .returning({ id: logEvents.id });
        batchUpdated += updated.length;
      }
    });

    totals.updated += batchUpdated;
    options.onBatch?.({ scanned: rows.length, updated: batchUpdated });

    if (rows.length < batchSize) {
      break;
    }
  }

  return totals;
}

export async function countMissingErrorFingerprints(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(logEvents)
    .where(
      and(
        inArray(logEvents.level, [...ERROR_LOG_LEVELS]),
        isNull(logEvents.fingerprint)
      )
    );
  return Number(row?.count ?? 0);
}
