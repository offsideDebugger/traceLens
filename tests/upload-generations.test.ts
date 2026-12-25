import "dotenv/config";

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";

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

const sampleEvent = (message: string) => ({
  timestamp: new Date("2024-01-15T10:00:00Z"),
  level: "INFO" as const,
  service: "api",
  message,
  metadata: {},
});

describe.skipIf(!dbAvailable)("upload generation isolation", () => {
  async function withInvestigation(
    run: (ctx: {
      workspaceId: string;
      investigationId: string;
    }) => Promise<void>
  ): Promise<void> {
    const { workspaces } = await import("@/db/schema");
    const { createInvestigation } = await import("@/db/investigations");

    const workspaceId = randomUUID();
    await db!.insert(workspaces).values({ id: workspaceId });
    const investigation = await createInvestigation(
      workspaceId,
      "Generation test"
    );

    try {
      await run({ workspaceId, investigationId: investigation.id });
    } finally {
      const { investigations } = await import("@/db/schema");
      await db!
        .delete(investigations)
        .where(eq(investigations.id, investigation.id));
      await db!.delete(workspaces).where(eq(workspaces.id, workspaceId));
    }
  }

  test("concurrent upload claims produce one winner and one conflict", async () => {
    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const { claimInvestigationUpload } = await import("@/db/uploads");

      const uploadA = randomUUID();
      const uploadB = randomUUID();
      const results = await Promise.all([
        claimInvestigationUpload({
          workspaceId,
          investigationId,
          uploadId: uploadA,
          filename: "a.jsonl",
          storageKey: `a-${uploadA}.jsonl`,
        }),
        claimInvestigationUpload({
          workspaceId,
          investigationId,
          uploadId: uploadB,
          filename: "b.jsonl",
          storageKey: `b-${uploadB}.jsonl`,
        }),
      ]);

      expect(results.map((result) => result.outcome).sort()).toEqual([
        "claimed",
        "conflict",
      ]);

      const { investigationUploads } = await import("@/db/schema");
      const rows = await db!
        .select()
        .from(investigationUploads)
        .where(eq(investigationUploads.investigationId, investigationId));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("PENDING");
    });
  });

  test("database partial unique index rejects a second in-progress upload", async () => {
    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const { claimInvestigationUpload } = await import("@/db/uploads");
      const { investigationUploads } = await import("@/db/schema");

      const uploadA = randomUUID();
      const claim = await claimInvestigationUpload({
        workspaceId,
        investigationId,
        uploadId: uploadA,
        filename: "a.jsonl",
        storageKey: `a-${uploadA}.jsonl`,
      });
      expect(claim.outcome).toBe("claimed");

      let insertError: unknown;
      try {
        await db!.insert(investigationUploads).values({
          id: randomUUID(),
          investigationId,
          status: "PROCESSING",
          filename: "b.jsonl",
          storageKey: "b.jsonl",
        });
      } catch (error) {
        insertError = error;
      }

      expect(insertError).toBeDefined();
    });
  });

  test("a successful replacement atomically swaps active events and removes the old generation", async () => {
    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const {
        claimInvestigationUpload,
        markUploadProcessing,
        insertUploadLogEvents,
        completeUploadById,
      } = await import("@/db/uploads");
      const { getInvestigationViewForWorkspace } = await import(
        "@/db/investigations"
      );
      const { investigationUploads, logEvents } = await import("@/db/schema");

      const uploadA = randomUUID();
      await claimInvestigationUpload({
        workspaceId,
        investigationId,
        uploadId: uploadA,
        filename: "a.jsonl",
        storageKey: `a-${uploadA}.jsonl`,
      });
      expect(await markUploadProcessing(uploadA)).toBe(true);
      await insertUploadLogEvents(uploadA, [
        sampleEvent("a1"),
        sampleEvent("a2"),
      ]);
      expect(
        await completeUploadById(uploadA, { totalEvents: 2, malformedLines: 0 })
      ).toBe(true);

      const uploadB = randomUUID();
      await claimInvestigationUpload({
        workspaceId,
        investigationId,
        uploadId: uploadB,
        filename: "b.jsonl",
        storageKey: `b-${uploadB}.jsonl`,
      });
      expect(await markUploadProcessing(uploadB)).toBe(true);
      await insertUploadLogEvents(uploadB, [sampleEvent("b1")]);

      const duringReplacement = await getInvestigationViewForWorkspace(
        workspaceId,
        investigationId
      );
      expect(duringReplacement?.activeUpload?.id).toBe(uploadA);
      expect(duringReplacement?.latestUpload?.id).toBe(uploadB);
      expect(duringReplacement?.latestUpload?.status).toBe("PROCESSING");

      expect(
        await completeUploadById(uploadB, { totalEvents: 1, malformedLines: 0 })
      ).toBe(true);

      const afterReplacement = await getInvestigationViewForWorkspace(
        workspaceId,
        investigationId
      );
      expect(afterReplacement?.activeUpload?.id).toBe(uploadB);
      expect(afterReplacement?.activeUpload?.isActive).toBe(true);
      expect(afterReplacement?.latestUpload?.id).toBe(uploadB);

      const uploads = await db!
        .select({ id: investigationUploads.id })
        .from(investigationUploads)
        .where(eq(investigationUploads.investigationId, investigationId));
      expect(uploads.map((row) => row.id)).toEqual([uploadB]);

      const oldEvents = await db!
        .select({ id: logEvents.id })
        .from(logEvents)
        .where(eq(logEvents.uploadId, uploadA));
      const newEvents = await db!
        .select({ id: logEvents.id })
        .from(logEvents)
        .where(eq(logEvents.uploadId, uploadB));
      expect(oldEvents).toHaveLength(0);
      expect(newEvents).toHaveLength(1);
    });
  });

  test("a failed replacement preserves the previous active data and stale jobs are no-ops", async () => {
    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const {
        claimInvestigationUpload,
        markUploadProcessing,
        insertUploadLogEvents,
        completeUploadById,
        failUploadById,
      } = await import("@/db/uploads");
      const { getInvestigationViewForWorkspace } = await import(
        "@/db/investigations"
      );
      const { logEvents, investigationUploads } = await import("@/db/schema");
      const { processIngestionJob, dbIngestionStore, UnrecoverableIngestionError } =
        await import("@/lib/ingestion");

      const uploadA = randomUUID();
      await claimInvestigationUpload({
        workspaceId,
        investigationId,
        uploadId: uploadA,
        filename: "a.jsonl",
        storageKey: `a-${uploadA}.jsonl`,
      });
      await markUploadProcessing(uploadA);
      await insertUploadLogEvents(uploadA, [
        sampleEvent("a1"),
        sampleEvent("a2"),
      ]);
      await completeUploadById(uploadA, { totalEvents: 2, malformedLines: 0 });

      const uploadB = randomUUID();
      await claimInvestigationUpload({
        workspaceId,
        investigationId,
        uploadId: uploadB,
        filename: "b.jsonl",
        storageKey: `b-${uploadB}.jsonl`,
      });
      await markUploadProcessing(uploadB);
      await insertUploadLogEvents(uploadB, [sampleEvent("b-partial")]);

      expect(
        await failUploadById(
          uploadB,
          "No valid log events were found in the uploaded file."
        )
      ).toBe(true);

      const view = await getInvestigationViewForWorkspace(
        workspaceId,
        investigationId
      );
      expect(view?.activeUpload?.id).toBe(uploadA);
      expect(view?.activeUpload?.totalEvents).toBe(2);
      expect(view?.latestUpload?.id).toBe(uploadB);
      expect(view?.latestUpload?.status).toBe("FAILED");

      const activeEvents = await db!
        .select({ id: logEvents.id })
        .from(logEvents)
        .where(eq(logEvents.uploadId, uploadA));
      const failedEvents = await db!
        .select({ id: logEvents.id })
        .from(logEvents)
        .where(eq(logEvents.uploadId, uploadB));
      expect(activeEvents).toHaveLength(2);
      expect(failedEvents).toHaveLength(0);

      expect(await completeUploadById(uploadB, { totalEvents: 99, malformedLines: 0 })).toBe(false);
      expect(await failUploadById(uploadB, "late failure")).toBe(false);
      expect(await markUploadProcessing(uploadB)).toBe(false);

      let staleError: unknown;
      try {
        await processIngestionJob(
          { uploadId: uploadB },
          dbIngestionStore,
          { filePath: "unused.jsonl" }
        );
      } catch (error) {
        staleError = error;
      }
      expect(staleError).toBeInstanceOf(UnrecoverableIngestionError);

      const afterStale = await getInvestigationViewForWorkspace(
        workspaceId,
        investigationId
      );
      expect(afterStale?.activeUpload?.id).toBe(uploadA);
      expect(afterStale?.activeUpload?.totalEvents).toBe(2);
      const rows = await db!
        .select({ id: investigationUploads.id })
        .from(investigationUploads)
        .where(eq(investigationUploads.investigationId, investigationId));
      expect(rows).toHaveLength(2);

      const stillActiveEvents = await db!
        .select({ id: logEvents.id })
        .from(logEvents)
        .where(eq(logEvents.uploadId, uploadA));
      expect(stillActiveEvents).toHaveLength(2);
    });
  });
});
