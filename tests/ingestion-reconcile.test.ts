import "dotenv/config";

import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Redis } from "ioredis";
import { Worker } from "bullmq";
import { eq, sql } from "drizzle-orm";

let dbAvailable = false;
let db: (typeof import("@/db/dbClient"))["default"] | null = null;
let redisAvailable = false;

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

try {
  const client = new Redis(
    process.env.REDIS_URL?.trim() || "redis://localhost:6379",
    {
      lazyConnect: true,
      connectTimeout: 1000,
      maxRetriesPerRequest: 1,
    }
  );
  await client.connect();
  redisAvailable = (await client.ping()) === "PONG";
  await client.quit();
} catch {
  redisAvailable = false;
}

const originalUploadDir = process.env.UPLOAD_DIR;

afterAll(async () => {
  const { closeIngestionQueue } = await import("@/lib/queue");
  await closeIngestionQueue();

  if (originalUploadDir === undefined) {
    delete process.env.UPLOAD_DIR;
  } else {
    process.env.UPLOAD_DIR = originalUploadDir;
  }
});

describe.skipIf(!dbAvailable || !redisAvailable)(
  "ingestion reconciliation",
  () => {
    async function withPendingUpload(
      options: { createFile?: boolean } = {}
    ): Promise<{
      workspaceId: string;
      investigationId: string;
      uploadId: string;
      storageKey: string | null;
      uploadDir: string | null;
      cleanup: () => Promise<void>;
    }> {
      const { workspaces, investigations } = await import("@/db/schema");
      const { createInvestigation } = await import("@/db/investigations");
      const { claimInvestigationUpload } = await import("@/db/uploads");

      const workspaceId = randomUUID();
      const uploadId = randomUUID();
      await db!.insert(workspaces).values({ id: workspaceId });
      const investigation = await createInvestigation(
        workspaceId,
        "Reconcile test"
      );

      let uploadDir: string | null = null;
      let storageKey: string | null = null;
      if (options.createFile) {
        uploadDir = await mkdtemp(path.join(tmpdir(), "tracelens-reconcile-"));
        process.env.UPLOAD_DIR = uploadDir;
        storageKey = `${investigation.id}-${uploadId}.jsonl`;
        await writeFile(path.join(uploadDir, storageKey), "{}\n", "utf8");
      }

      await claimInvestigationUpload({
        workspaceId,
        investigationId: investigation.id,
        uploadId,
        filename: "logs.jsonl",
        storageKey: storageKey ?? `${investigation.id}-${uploadId}.jsonl`,
      });

      return {
        workspaceId,
        investigationId: investigation.id,
        uploadId,
        storageKey,
        uploadDir,
        cleanup: async () => {
          await db!
            .delete(investigations)
            .where(eq(investigations.id, investigation.id));
          await db!.delete(workspaces).where(eq(workspaces.id, workspaceId));
          if (uploadDir) {
            await rm(uploadDir, { recursive: true, force: true });
          }
        },
      };
    }

    test("re-enqueues a PENDING upload whose deterministic job is missing", async () => {
      const { reconcileIngestionState } = await import(
        "@/lib/ingestion-reconcile"
      );
      const { getIngestionJobId, getIngestionQueue, INGESTION_JOB_NAME } =
        await import("@/lib/queue");

      const ctx = await withPendingUpload();
      try {
        await reconcileIngestionState();

        const queue = getIngestionQueue();
        const job = await queue.getJob(getIngestionJobId(ctx.uploadId));
        expect(job?.id).toBe(getIngestionJobId(ctx.uploadId));
        expect(job?.name).toBe(INGESTION_JOB_NAME);
        expect(job?.data).toEqual({
          uploadId: ctx.uploadId,
          storageKey: `${ctx.investigationId}-${ctx.uploadId}.jsonl`,
        });

        await job?.remove();
      } finally {
        await ctx.cleanup();
      }
    });

    test("finalizes a non-terminal upload after its BullMQ job has permanently failed and then cleans the file", async () => {
      const { reconcileIngestionState } = await import(
        "@/lib/ingestion-reconcile"
      );
      const {
        getIngestionJobId,
        getIngestionQueue,
        getRedisConnectionOptions,
        INGESTION_JOB_NAME,
        INGESTION_QUEUE_NAME,
      } = await import("@/lib/queue");
      const { investigationUploads } = await import("@/db/schema");

      const ctx = await withPendingUpload({ createFile: true });
      const queue = getIngestionQueue();
      const jobId = getIngestionJobId(ctx.uploadId);
      const job = await queue.add(
        INGESTION_JOB_NAME,
        { uploadId: ctx.uploadId },
        { jobId, attempts: 1 }
      );

      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error("Timed out waiting for simulated job failure"));
          }, 5000);

          const failingWorker = new Worker(
            INGESTION_QUEUE_NAME,
            async () => {
              throw new Error("simulated permanent failure");
            },
            { connection: getRedisConnectionOptions() }
          );

          failingWorker.on("failed", () => {
            clearTimeout(timeout);
            void failingWorker.close().then(
              () => resolve(),
              (error) => reject(error)
            );
          });
          failingWorker.on("error", (error) => {
            clearTimeout(timeout);
            reject(error);
          });
        });

        expect(await job.getState()).toBe("failed");

        await reconcileIngestionState();

        const [row] = await db!
          .select()
          .from(investigationUploads)
          .where(eq(investigationUploads.id, ctx.uploadId));
        expect(row?.status).toBe("FAILED");
        expect(row?.errorMessage).toBe(
          "Log processing failed. Please try again or upload a different file."
        );
        expect(row?.totalEvents).toBe(0);

        let fileMissing = false;
        try {
          await readFile(path.join(ctx.uploadDir!, ctx.storageKey!));
        } catch (error) {
          fileMissing = (error as NodeJS.ErrnoException).code === "ENOENT";
        }
        expect(fileMissing).toBe(true);
      } finally {
        await job.remove().catch(() => undefined);
        await ctx.cleanup();
      }
    });
  }
);
