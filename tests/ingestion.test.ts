import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  finalizeIngestionFailure,
  getSafeFailureMessage,
  isUnrecoverableIngestionError,
  processIngestionJob,
  UnrecoverableIngestionError,
  type IngestionResult,
  type IngestionStore,
} from "@/lib/ingestion";
import { getIngestionJobId, type IngestionJobData } from "@/lib/queue";
import type { ParsedLogEvent } from "@/lib/log-parser";

interface FakeStoreOptions {
  markProcessingResult?: boolean;
  markCompletedResult?: boolean;
  markFailedResult?: boolean;
  failInsert?: boolean;
  insertError?: unknown;
  failMarkFailed?: boolean;
}

function createFakeStore(options: FakeStoreOptions = {}) {
  const order: string[] = [];
  const calls = {
    processed: [] as string[],
    cleared: [] as string[],
    batches: [] as ParsedLogEvent[][],
    completed: [] as Array<{ uploadId: string; stats: IngestionResult }>,
    failed: [] as Array<{ uploadId: string; message: string }>,
  };

  const store: IngestionStore = {
    async markProcessing(uploadId) {
      order.push("markProcessing");
      calls.processed.push(uploadId);
      return options.markProcessingResult ?? true;
    },
    async clearEvents(uploadId) {
      order.push("clearEvents");
      calls.cleared.push(uploadId);
    },
    async insertEvents(_uploadId, events) {
      order.push("insertEvents");
      calls.batches.push(events);
      if (options.insertError !== undefined) {
        throw options.insertError;
      }
      if (options.failInsert) {
        throw new Error("simulated database outage");
      }
    },
    async markCompleted(uploadId, stats) {
      order.push("markCompleted");
      calls.completed.push({ uploadId, stats });
      return options.markCompletedResult ?? true;
    },
    async markFailed(uploadId, message) {
      order.push("markFailed");
      calls.failed.push({ uploadId, message });
      if (options.failMarkFailed) {
        throw new Error("simulated failure-persistence outage");
      }
      return options.markFailedResult ?? true;
    },
  };

  return { store, calls, order };
}

const job: IngestionJobData = {
  uploadId: "22222222-2222-4222-8222-222222222222",
};

async function withTempFile(
  content: string,
  run: (filePath: string) => Promise<void>
): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "tracelens-ingestion-"));
  const filePath = path.join(dir, "events.jsonl");
  try {
    await writeFile(filePath, content, "utf8");
    await run(filePath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("worker ingestion processing", () => {
  test("parses, batch-inserts and marks an upload completed", async () => {
    const content = [
      JSON.stringify({
        timestamp: "2024-01-15T10:00:00Z",
        level: "warning",
        service: "api",
        message: "first",
      }),
      "not json",
      JSON.stringify({
        timestamp: "2024-01-15T10:00:01Z",
        level: "error",
        message: "second",
      }),
      JSON.stringify({
        timestamp: "2024-01-15T10:00:02Z",
        level: "info",
        message: "third",
      }),
    ].join("\n");

    await withTempFile(content, async (filePath) => {
      const { store, calls, order } = createFakeStore();
      const result = await processIngestionJob(job, store, {
        filePath,
        batchSize: 2,
      });

      expect(result).toEqual({ totalEvents: 3, malformedLines: 1 });
      expect(order).toEqual([
        "markProcessing",
        "clearEvents",
        "insertEvents",
        "insertEvents",
        "markCompleted",
      ]);
      expect(calls.processed).toEqual([job.uploadId]);
      expect(calls.cleared).toEqual([job.uploadId]);
      expect(calls.batches.map((batch) => batch.length)).toEqual([2, 1]);
      expect(calls.completed).toEqual([
        {
          uploadId: job.uploadId,
          stats: { totalEvents: 3, malformedLines: 1 },
        },
      ]);
      expect(calls.failed).toEqual([]);
    });
  });

  test("fails unrecoverably when the upload is stale or missing", async () => {
    const { store, calls } = createFakeStore({ markProcessingResult: false });

    let caught: unknown;
    try {
      await processIngestionJob(job, store, { filePath: "ignored.jsonl" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnrecoverableIngestionError);
    expect(isUnrecoverableIngestionError(caught)).toBe(true);
    expect(getSafeFailureMessage(caught)).toBe("Upload is no longer available");
    expect(calls.cleared).toEqual([]);
    expect(calls.completed).toEqual([]);

    await finalizeIngestionFailure(store, job.uploadId, caught);
    expect(calls.failed).toEqual([
      { uploadId: job.uploadId, message: "Upload is no longer available" },
    ]);
  });

  test("fails unrecoverably when the uploaded file is missing", async () => {
    const { store, calls } = createFakeStore();

    let caught: unknown;
    try {
      await processIngestionJob(job, store, {
        filePath: path.join(tmpdir(), "definitely-missing-trace-lens.jsonl"),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnrecoverableIngestionError);
    expect(getSafeFailureMessage(caught)).toBe(
      "Uploaded file is no longer available."
    );
    expect(calls.completed).toEqual([]);
    expect(calls.failed).toEqual([]);

    await finalizeIngestionFailure(store, job.uploadId, caught);
    expect(calls.failed[0]?.message).toBe(
      "Uploaded file is no longer available."
    );
  });

  test("fails unrecoverably when no valid events are found", async () => {
    await withTempFile(
      '{broken\n{"message":"missing timestamp"}\n',
      async (filePath) => {
        const { store, calls } = createFakeStore();

        let caught: unknown;
        try {
          await processIngestionJob(job, store, { filePath });
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(UnrecoverableIngestionError);
        expect(getSafeFailureMessage(caught)).toBe(
          "No valid log events were found in the uploaded file."
        );
        expect(calls.completed).toEqual([]);

        await finalizeIngestionFailure(store, job.uploadId, caught);
        expect(calls.failed).toEqual([
          {
            uploadId: job.uploadId,
            message: "No valid log events were found in the uploaded file.",
          },
        ]);
      }
    );
  });

  test("fails when completion loses to a stale/terminal upload", async () => {
    await withTempFile(
      `${JSON.stringify({
        timestamp: "2024-01-15T10:00:00Z",
        level: "info",
        message: "hello",
      })}\n`,
      async (filePath) => {
        const { store, calls } = createFakeStore({
          markCompletedResult: false,
        });

        let caught: unknown;
        try {
          await processIngestionJob(job, store, { filePath });
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(UnrecoverableIngestionError);
        expect(getSafeFailureMessage(caught)).toBe("Upload is no longer available");
        expect(calls.failed).toEqual([]);
      }
    );
  });

  test("propagates retryable failures and exposes only a safe message", async () => {
    await withTempFile(
      `${JSON.stringify({
        timestamp: "2024-01-15T10:00:00Z",
        level: "info",
        message: "hello",
      })}\n`,
      async (filePath) => {
        const { store, calls } = createFakeStore({ failInsert: true });

        let caught: unknown;
        try {
          await processIngestionJob(job, store, { filePath });
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(Error);
        expect(isUnrecoverableIngestionError(caught)).toBe(false);
        expect((caught as Error).message).toBe("simulated database outage");
        expect(calls.completed).toEqual([]);
        expect(calls.failed).toEqual([]);

        await finalizeIngestionFailure(store, job.uploadId, caught);
        const failureMessage = calls.failed[0]?.message ?? "";
        expect(failureMessage).toBe(
          "Log processing failed. Please try again or upload a different file."
        );
        expect(failureMessage).not.toContain("simulated database outage");
      }
    );
  });

  test("propagates finalization failures instead of swallowing them", async () => {
    const { store } = createFakeStore({ failMarkFailed: true });

    await expect(
      finalizeIngestionFailure(store, job.uploadId, new Error("boom"))
    ).rejects.toThrow("simulated failure-persistence outage");
  });

  test("treats a deleted upload foreign-key violation as unrecoverable", async () => {
    await withTempFile(
      `${JSON.stringify({
        timestamp: "2024-01-15T10:00:00Z",
        level: "info",
        message: "hello",
      })}\n`,
      async (filePath) => {
        const { store, calls } = createFakeStore({
          insertError: { cause: { code: "23503" } },
        });

        let caught: unknown;
        try {
          await processIngestionJob(job, store, { filePath });
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(UnrecoverableIngestionError);
        expect(isUnrecoverableIngestionError(caught)).toBe(true);
        expect(getSafeFailureMessage(caught)).toBe(
          "Upload is no longer available"
        );
        expect(calls.completed).toEqual([]);
      }
    );
  });

  test("uses stable, unique job ids per upload", () => {
    const jobIdA = getIngestionJobId(job.uploadId);
    const jobIdAAgain = getIngestionJobId(job.uploadId);
    const jobIdB = getIngestionJobId(
      "33333333-3333-4333-8333-333333333333"
    );

    expect(jobIdA).toBe(jobIdAAgain);
    expect(jobIdA).not.toBe(jobIdB);
    expect(jobIdA).not.toContain(":");
  });
});
