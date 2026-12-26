import "dotenv/config";

import { UnrecoverableError, Worker } from "bullmq";
import db from "@/db/dbClient";
import { getUploadById } from "@/db/uploads";
import {
  dbIngestionStore,
  finalizeIngestionFailure,
  getSafeFailureMessage,
  isUnrecoverableIngestionError,
  processIngestionJob,
  UnrecoverableIngestionError,
  type IngestionResult,
} from "@/lib/ingestion";
import { reconcileIngestionState } from "@/lib/ingestion-reconcile";
import {
  closeIngestionQueue,
  getRedisConnectionOptions,
  INGESTION_MAX_ATTEMPTS,
  INGESTION_QUEUE_NAME,
  type IngestionJobData,
} from "@/lib/queue";
import {
  deleteUploadedFile,
  getUploadDir,
  resolveUploadPath,
} from "@/lib/storage";

const RECONCILE_INTERVAL_MS = 60_000;

function getConcurrency(): number {
  const raw = process.env.INGESTION_CONCURRENCY;
  if (!raw) {
    return 2;
  }

  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 2;
}

async function cleanupUpload(storageKey: string, context: string): Promise<void> {
  try {
    await deleteUploadedFile(storageKey);
  } catch (error) {
    console.error(`[worker] Failed to clean up upload (${context}):`, error);
  }
}

const concurrency = getConcurrency();

const worker = new Worker<IngestionJobData, IngestionResult>(
  INGESTION_QUEUE_NAME,
  async (job) => {
    const { uploadId } = job.data;
    const upload = await getUploadById(uploadId);

    if (!upload) {
      console.log(`[worker] Skipping stale job ${job.id}: upload not found`);
      if (job.data.storageKey) {
        await cleanupUpload(job.data.storageKey, "stale missing upload");
      }
      return { totalEvents: 0, malformedLines: 0 };
    }

    if (upload.status === "COMPLETED" || upload.status === "FAILED") {
      console.log(
        `[worker] Skipping stale job ${job.id}: upload already ${upload.status}`
      );
      if (upload.storageKey) {
        await cleanupUpload(upload.storageKey, "stale terminal upload");
      }
      return {
        totalEvents: upload.totalEvents,
        malformedLines: upload.malformedLines,
      };
    }

    const storageKey = upload.storageKey;

    try {
      if (!storageKey) {
        throw new UnrecoverableIngestionError(
          "Uploaded file is no longer available."
        );
      }

      const result = await processIngestionJob(job.data, dbIngestionStore, {
        filePath: resolveUploadPath(storageKey),
      });
      await cleanupUpload(storageKey, "completed job");
      return result;
    } catch (error) {
      const attempts =
        typeof job.opts.attempts === "number" && job.opts.attempts > 0
          ? job.opts.attempts
          : INGESTION_MAX_ATTEMPTS;
      const unrecoverable = isUnrecoverableIngestionError(error);
      const finalAttempt =
        unrecoverable || job.attemptsMade + 1 >= attempts;

      console.error(
        `[worker] Job ${job.id} attempt ${job.attemptsMade + 1}/${attempts} failed:`,
        error
      );

      if (finalAttempt) {
        // If persisting terminal failure fails, this throws before cleanup:
        // the file stays intact and reconciliation will finish the transition.
        await finalizeIngestionFailure(dbIngestionStore, uploadId, error);
        if (storageKey) {
          await cleanupUpload(storageKey, "final failure");
        }
      }

      if (unrecoverable) {
        throw new UnrecoverableError(getSafeFailureMessage(error));
      }
      throw error;
    }
  },
  {
    connection: getRedisConnectionOptions(),
    concurrency,
  }
);

worker.on("completed", (job) => {
  console.log(`[worker] Job ${job.id} completed`);
});

worker.on("failed", (job, error) => {
  console.error(
    `[worker] Job ${job?.id ?? "unknown"} failed permanently:`,
    error.message
  );
});

worker.on("error", (error) => {
  console.error("[worker] Worker error:", error);
});

async function runReconcile(): Promise<void> {
  try {
    await reconcileIngestionState();
  } catch (error) {
    console.error("[worker] Ingestion reconciliation failed:", error);
  }
}

let reconcileTimer: ReturnType<typeof setInterval> | null = null;
void runReconcile();
reconcileTimer = setInterval(() => {
  void runReconcile();
}, RECONCILE_INTERVAL_MS);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  console.log(`[worker] ${signal} received, shutting down gracefully...`);

  if (reconcileTimer) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
  }

  try {
    await worker.close();
    await closeIngestionQueue();
    await db.$client.end();
  } catch (error) {
    console.error("[worker] Error during shutdown:", error);
  }

  console.log("[worker] Shutdown complete");
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

console.log(
  `[worker] Ingestion worker started (queue=${INGESTION_QUEUE_NAME}, concurrency=${concurrency}, uploadDir=${getUploadDir()})`
);
