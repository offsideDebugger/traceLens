import { and, desc, eq, inArray, ne } from "drizzle-orm";
import db from "@/db/dbClient";
import {
  investigationUploads,
  investigations,
  logEvents,
} from "@/db/schema";
import {
  computeLogFingerprint,
  isErrorLogLevel,
} from "@/lib/error-fingerprint";
import type { ParsedLogEvent } from "@/lib/log-parser";

export type InvestigationUploadRow = typeof investigationUploads.$inferSelect;

const IN_PROGRESS_STATUSES = ["PENDING", "PROCESSING"] as const;

export type ClaimUploadResult =
  | { outcome: "claimed"; upload: InvestigationUploadRow }
  | { outcome: "conflict" }
  | { outcome: "not_found" };

function hasPgErrorCode(error: unknown, expectedCode: string): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return false;
    }

    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === expectedCode) {
      return true;
    }

    current = candidate.cause;
  }

  return false;
}

export async function getInProgressUploadForInvestigation(
  investigationId: string
): Promise<InvestigationUploadRow | null> {
  const [upload] = await db
    .select()
    .from(investigationUploads)
    .where(
      and(
        eq(investigationUploads.investigationId, investigationId),
        inArray(investigationUploads.status, [...IN_PROGRESS_STATUSES])
      )
    )
    .limit(1);

  return upload ?? null;
}

export async function getUploadById(
  uploadId: string
): Promise<InvestigationUploadRow | null> {
  const [upload] = await db
    .select()
    .from(investigationUploads)
    .where(eq(investigationUploads.id, uploadId))
    .limit(1);

  return upload ?? null;
}

export async function listNonTerminalUploads(
  limit = 100
): Promise<InvestigationUploadRow[]> {
  return db
    .select()
    .from(investigationUploads)
    .where(inArray(investigationUploads.status, [...IN_PROGRESS_STATUSES]))
    .orderBy(investigationUploads.createdAt)
    .limit(limit);
}

export async function getUploadsByStorageKeys(
  storageKeys: string[]
): Promise<Pick<InvestigationUploadRow, "id" | "status" | "storageKey">[]> {
  if (storageKeys.length === 0) {
    return [];
  }

  return db
    .select({
      id: investigationUploads.id,
      status: investigationUploads.status,
      storageKey: investigationUploads.storageKey,
    })
    .from(investigationUploads)
    .where(inArray(investigationUploads.storageKey, storageKeys));
}

export async function getUploadsForInvestigations(
  investigationIds: string[]
): Promise<InvestigationUploadRow[]> {
  if (investigationIds.length === 0) {
    return [];
  }

  return db
    .select()
    .from(investigationUploads)
    .where(inArray(investigationUploads.investigationId, investigationIds))
    .orderBy(desc(investigationUploads.createdAt));
}

/**
 * Atomically claims an upload slot for an investigation. The investigation
 * row lock serializes concurrent claims, while the partial unique index is the
 * final database-level guard against two in-progress uploads.
 */
export async function claimInvestigationUpload(params: {
  workspaceId: string;
  investigationId: string;
  uploadId: string;
  filename: string;
  storageKey: string;
}): Promise<ClaimUploadResult> {
  try {
    return await db.transaction(async (tx) => {
      const [investigation] = await tx
        .select({ id: investigations.id })
        .from(investigations)
        .where(
          and(
            eq(investigations.id, params.investigationId),
            eq(investigations.workspaceId, params.workspaceId)
          )
        )
        .limit(1)
        .for("update");

      if (!investigation) {
        return { outcome: "not_found" };
      }

      const [inProgress] = await tx
        .select({ id: investigationUploads.id })
        .from(investigationUploads)
        .where(
          and(
            eq(
              investigationUploads.investigationId,
              params.investigationId
            ),
            inArray(investigationUploads.status, [...IN_PROGRESS_STATUSES])
          )
        )
        .limit(1);

      if (inProgress) {
        return { outcome: "conflict" };
      }

      const [upload] = await tx
        .insert(investigationUploads)
        .values({
          id: params.uploadId,
          investigationId: params.investigationId,
          status: "PENDING",
          isActive: false,
          filename: params.filename,
          storageKey: params.storageKey,
        })
        .returning();

      if (!upload) {
        throw new Error("Failed to claim investigation upload");
      }

      return { outcome: "claimed", upload };
    });
  } catch (error) {
    if (hasPgErrorCode(error, "23505")) {
      return { outcome: "conflict" };
    }
    throw error;
  }
}

export async function markUploadProcessing(uploadId: string): Promise<boolean> {
  const rows = await db
    .update(investigationUploads)
    .set({
      status: "PROCESSING",
      startedAt: new Date(),
    })
    .where(
      and(
        eq(investigationUploads.id, uploadId),
        inArray(investigationUploads.status, [...IN_PROGRESS_STATUSES])
      )
    )
    .returning({ id: investigationUploads.id });

  return rows.length > 0;
}

export async function clearUploadLogEvents(uploadId: string): Promise<void> {
  await db.delete(logEvents).where(eq(logEvents.uploadId, uploadId));
}

export async function insertUploadLogEvents(
  uploadId: string,
  events: ParsedLogEvent[]
): Promise<void> {
  if (events.length === 0) {
    return;
  }

  const rows = events.map((event) => ({
    uploadId,
    timestamp: event.timestamp,
    level: event.level,
    service: event.service,
    message: event.message,
    metadata: event.metadata,
    fingerprint: isErrorLogLevel(event.level)
      ? computeLogFingerprint(event)
      : null,
  }));

  await db.insert(logEvents).values(rows);
}

async function getUploadOwner(
  uploadId: string
): Promise<{ investigationId: string } | null> {
  const [owner] = await db
    .select({ investigationId: investigationUploads.investigationId })
    .from(investigationUploads)
    .where(eq(investigationUploads.id, uploadId))
    .limit(1);

  return owner ?? null;
}

/**
 * Atomically publishes a completed upload as the investigation's active
 * snapshot. Partial/failed previous rows and the superseded active generation
 * are deleted in the same transaction; log_events cascade from their upload
 * rows.
 */
export async function completeUploadById(
  uploadId: string,
  stats: { totalEvents: number; malformedLines: number }
): Promise<boolean> {
  const owner = await getUploadOwner(uploadId);
  if (!owner) {
    return false;
  }

  return db.transaction(async (tx) => {
    const [investigation] = await tx
      .select({ id: investigations.id })
      .from(investigations)
      .where(eq(investigations.id, owner.investigationId))
      .limit(1)
      .for("update");

    if (!investigation) {
      return false;
    }

    const [upload] = await tx
      .select()
      .from(investigationUploads)
      .where(
        and(
          eq(investigationUploads.id, uploadId),
          eq(investigationUploads.investigationId, owner.investigationId)
        )
      )
      .limit(1)
      .for("update");

    if (
      !upload ||
      !IN_PROGRESS_STATUSES.includes(
        upload.status as (typeof IN_PROGRESS_STATUSES)[number]
      )
    ) {
      return false;
    }

    // Clear the old active flag first so the partial unique index sees at
    // most one active row throughout the transaction.
    await tx
      .update(investigationUploads)
      .set({ isActive: false })
      .where(
        and(
          eq(investigationUploads.investigationId, owner.investigationId),
          eq(investigationUploads.isActive, true)
        )
      );

    const completed = await tx
      .update(investigationUploads)
      .set({
        status: "COMPLETED",
        isActive: true,
        totalEvents: stats.totalEvents,
        malformedLines: stats.malformedLines,
        errorMessage: null,
        finishedAt: new Date(),
      })
      .where(
        and(
          eq(investigationUploads.id, uploadId),
          inArray(investigationUploads.status, [...IN_PROGRESS_STATUSES])
        )
      )
      .returning({ id: investigationUploads.id });

    if (completed.length === 0) {
      throw new Error("Upload changed state before completion");
    }

    await tx
      .delete(investigationUploads)
      .where(
        and(
          eq(investigationUploads.investigationId, owner.investigationId),
          ne(investigationUploads.id, uploadId)
        )
      );

    return true;
  });
}

/**
 * Marks only this upload attempt as failed and removes only its own staged
 * events. Any previously active upload/events are intentionally untouched.
 */
export async function failUploadById(
  uploadId: string,
  errorMessage: string
): Promise<boolean> {
  const owner = await getUploadOwner(uploadId);
  if (!owner) {
    return false;
  }

  return db.transaction(async (tx) => {
    const [investigation] = await tx
      .select({ id: investigations.id })
      .from(investigations)
      .where(eq(investigations.id, owner.investigationId))
      .limit(1)
      .for("update");

    if (!investigation) {
      return false;
    }

    const [upload] = await tx
      .select({ status: investigationUploads.status })
      .from(investigationUploads)
      .where(
        and(
          eq(investigationUploads.id, uploadId),
          eq(investigationUploads.investigationId, owner.investigationId)
        )
      )
      .limit(1)
      .for("update");

    if (
      !upload ||
      !IN_PROGRESS_STATUSES.includes(
        upload.status as (typeof IN_PROGRESS_STATUSES)[number]
      )
    ) {
      return false;
    }

    await tx.delete(logEvents).where(eq(logEvents.uploadId, uploadId));

    const failed = await tx
      .update(investigationUploads)
      .set({
        status: "FAILED",
        isActive: false,
        totalEvents: 0,
        malformedLines: 0,
        errorMessage,
        finishedAt: new Date(),
      })
      .where(
        and(
          eq(investigationUploads.id, uploadId),
          inArray(investigationUploads.status, [...IN_PROGRESS_STATUSES])
        )
      )
      .returning({ id: investigationUploads.id });

    if (failed.length === 0) {
      throw new Error("Upload changed state before failure finalization");
    }

    return true;
  });
}
