import "dotenv/config";

import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";

let dbAvailable = false;
let db: (typeof import("@/db/dbClient"))["default"] | null = null;

if (process.env.DATABASE_URL) {
  try {
    const dbModule = await import("@/db/dbClient");
    await dbModule.default.execute(sql`select 1`);
    db = dbModule.default;
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
}

const createdWorkspaceIds: string[] = [];

afterAll(async () => {
  if (!db || createdWorkspaceIds.length === 0) {
    return;
  }
  const { investigations, workspaces } = await import("@/db/schema");
  await db
    .delete(investigations)
    .where(inArray(investigations.workspaceId, createdWorkspaceIds));
  await db.delete(workspaces).where(inArray(workspaces.id, createdWorkspaceIds));
});

describe.skipIf(!dbAvailable)("legacy fingerprint backfill", () => {
  test("backfills equivalent ERROR/FATAL rows idempotently and leaves other rows untouched", async () => {
    const { workspaces, logEvents } = await import("@/db/schema");
    const { createInvestigation } = await import("@/db/investigations");
    const {
      claimInvestigationUpload,
      markUploadProcessing,
      insertUploadLogEvents,
      completeUploadById,
    } = await import("@/db/uploads");
    const {
      backfillMissingErrorFingerprints,
      countMissingErrorFingerprints,
    } = await import("@/lib/fingerprint-backfill");
    const { getInvestigationAnalysisForWorkspace } = await import(
      "@/db/analysis"
    );

    const workspaceId = randomUUID();
    createdWorkspaceIds.push(workspaceId);
    await db!.insert(workspaces).values({ id: workspaceId });
    const investigation = await createInvestigation(
      workspaceId,
      "Backfill test"
    );

    const uploadId = randomUUID();
    const claim = await claimInvestigationUpload({
      workspaceId,
      investigationId: investigation.id,
      uploadId,
      filename: "legacy.jsonl",
      storageKey: `${investigation.id}-${uploadId}.jsonl`,
    });
    expect(claim.outcome).toBe("claimed");
    await markUploadProcessing(uploadId);
    await insertUploadLogEvents(uploadId, [
      {
        timestamp: new Date("2024-01-15T09:59:00.000Z"),
        level: "INFO",
        service: "api",
        message: "startup",
        metadata: {},
      },
    ]);
    await completeUploadById(uploadId, {
      totalEvents: 1,
      malformedLines: 0,
    });

    await db!.insert(logEvents).values([
      {
        uploadId,
        timestamp: new Date("2024-01-15T10:00:00.000Z"),
        level: "ERROR",
        service: "checkout",
        message: "Payment failed for order 123",
        metadata: {},
        fingerprint: null,
      },
      {
        uploadId,
        timestamp: new Date("2024-01-15T10:00:01.000Z"),
        level: "ERROR",
        service: "checkout",
        message: "Payment failed for order 456",
        metadata: {},
        fingerprint: null,
      },
      {
        uploadId,
        timestamp: new Date("2024-01-15T10:00:02.000Z"),
        level: "ERROR",
        service: "api",
        message: "Cache connection refused",
        metadata: {},
        fingerprint: null,
      },
      {
        uploadId,
        timestamp: new Date("2024-01-15T10:00:03.000Z"),
        level: "FATAL",
        service: "api",
        message: "Cache connection refused",
        metadata: {},
        fingerprint: null,
      },
      {
        uploadId,
        timestamp: new Date("2024-01-15T10:00:04.000Z"),
        level: "INFO",
        service: "api",
        message: "Legacy info row stays null",
        metadata: {},
        fingerprint: null,
      },
    ]);

    const missingBefore = await countMissingErrorFingerprints();
    expect(missingBefore).toBeGreaterThanOrEqual(4);

    const first = await backfillMissingErrorFingerprints({ batchSize: 1 });
    expect(first.scanned).toBeGreaterThanOrEqual(4);
    expect(first.updated).toBe(first.scanned);
    expect(await countMissingErrorFingerprints()).toBe(
      missingBefore - first.updated
    );

    const rows = await db!
      .select()
      .from(logEvents)
      .where(sql`${logEvents.uploadId} = ${uploadId}`);

    const paymentRows = rows.filter((row) =>
      row.message.startsWith("Payment failed")
    );
    expect(paymentRows).toHaveLength(2);
    expect(paymentRows[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(paymentRows[0]?.fingerprint).toBe(paymentRows[1]?.fingerprint);

    const cacheError = rows.find(
      (row) => row.message === "Cache connection refused" && row.level === "ERROR"
    );
    const cacheFatal = rows.find(
      (row) => row.message === "Cache connection refused" && row.level === "FATAL"
    );
    expect(cacheError?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheFatal?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheError?.fingerprint).not.toBe(paymentRows[0]?.fingerprint);
    expect(cacheFatal?.fingerprint).not.toBe(cacheError?.fingerprint);

    const legacyInfo = rows.find(
      (row) => row.message === "Legacy info row stays null"
    );
    expect(legacyInfo?.fingerprint).toBeNull();

    const second = await backfillMissingErrorFingerprints({ batchSize: 2 });
    expect(second).toEqual({ scanned: 0, updated: 0 });

    const analysis = await getInvestigationAnalysisForWorkspace(
      workspaceId,
      investigation.id
    );
    expect(analysis?.errorEvents).toBe(4);
    expect(analysis?.errorGroups).toHaveLength(3);
    expect(analysis?.errorGroups[0]?.count).toBe(2);
  });
});
