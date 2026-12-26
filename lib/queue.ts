import { Queue } from "bullmq";
import type { IngestionResult } from "@/lib/ingestion";

export const INGESTION_QUEUE_NAME = "log-ingestion";
export const INGESTION_JOB_NAME = "ingest-jsonl";
export const INGESTION_MAX_ATTEMPTS = 3;

export interface IngestionJobData {
  uploadId: string;
  // Included so stale jobs (e.g. after investigation deletion) can still clean
  // up their temp file. Optional for jobs enqueued before this field existed.
  storageKey?: string;
}

export function getIngestionJobId(uploadId: string): string {
  // BullMQ custom ids must not contain ":". The upload id is a durable
  // generation id, so re-enqueueing the same upload is idempotent.
  return `ingest-${uploadId}`;
}

export function getRedisConnectionOptions() {
  return {
    url: process.env.REDIS_URL?.trim() || "redis://localhost:6379",
    maxRetriesPerRequest: null as null,
  };
}

const globalForQueue = globalThis as unknown as {
  traceLensIngestionQueue?: Queue<IngestionJobData, IngestionResult>;
};

export function getIngestionQueue(): Queue<IngestionJobData, IngestionResult> {
  if (globalForQueue.traceLensIngestionQueue) {
    return globalForQueue.traceLensIngestionQueue;
  }

  const queue = new Queue<IngestionJobData, IngestionResult>(
    INGESTION_QUEUE_NAME,
    {
      connection: getRedisConnectionOptions(),
      defaultJobOptions: {
        attempts: INGESTION_MAX_ATTEMPTS,
        backoff: {
          type: "exponential",
          delay: 2000,
        },
        removeOnComplete: {
          age: 60 * 60 * 24,
          count: 1000,
        },
        removeOnFail: {
          age: 60 * 60 * 24 * 7,
          count: 1000,
        },
      },
    }
  );

  queue.on("error", (error) => {
    console.error("[queue] Ingestion queue error:", error);
  });

  globalForQueue.traceLensIngestionQueue = queue;
  return queue;
}

export async function enqueueIngestionJob(
  data: IngestionJobData
): Promise<{ jobId: string }> {
  const jobId = getIngestionJobId(data.uploadId);
  const queue = getIngestionQueue();

  await queue.add(INGESTION_JOB_NAME, data, { jobId });

  return { jobId };
}

export async function closeIngestionQueue(): Promise<void> {
  const queue = globalForQueue.traceLensIngestionQueue;
  if (!queue) {
    return;
  }

  globalForQueue.traceLensIngestionQueue = undefined;
  await queue.close();
}
