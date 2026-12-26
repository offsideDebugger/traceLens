import {
  clearUploadLogEvents,
  completeUploadById,
  failUploadById,
  insertUploadLogEvents,
  markUploadProcessing,
} from "@/db/uploads";
import { NoValidLogEventsError, parseJsonlFile } from "@/lib/log-parser";
import type { IngestionJobData } from "@/lib/queue";
import type { ParsedLogEvent } from "@/lib/log-parser";

export interface IngestionResult {
  totalEvents: number;
  malformedLines: number;
}

export class UnrecoverableIngestionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnrecoverableIngestionError";
  }
}

export interface IngestionStore {
  markProcessing(uploadId: string): Promise<boolean>;
  clearEvents(uploadId: string): Promise<void>;
  insertEvents(uploadId: string, events: ParsedLogEvent[]): Promise<void>;
  markCompleted(uploadId: string, stats: IngestionResult): Promise<boolean>;
  markFailed(uploadId: string, errorMessage: string): Promise<boolean>;
}

export const dbIngestionStore: IngestionStore = {
  markProcessing: markUploadProcessing,
  clearEvents: clearUploadLogEvents,
  insertEvents: insertUploadLogEvents,
  markCompleted: completeUploadById,
  markFailed: failUploadById,
};

export interface ProcessIngestionOptions {
  batchSize?: number;
  filePath: string;
}

function getIngestionBatchSize(): number {
  const raw = process.env.INGESTION_BATCH_SIZE;
  if (!raw) {
    return 500;
  }

  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 500;
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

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

export function isUnrecoverableIngestionError(
  error: unknown
): error is UnrecoverableIngestionError {
  return error instanceof UnrecoverableIngestionError;
}

export function getSafeFailureMessage(error: unknown): string {
  if (error instanceof UnrecoverableIngestionError) {
    return error.message;
  }
  if (error instanceof NoValidLogEventsError) {
    return "No valid log events were found in the uploaded file.";
  }
  return "Log processing failed. Please try again or upload a different file.";
}

/**
 * Process one queued ingestion job. All reads/writes are scoped to the upload
 * generation in the job: retries clear and re-insert only this upload's staged
 * events, and completion/failure transitions are conditional on the upload
 * still being non-terminal.
 */
export async function processIngestionJob(
  data: IngestionJobData,
  store: IngestionStore = dbIngestionStore,
  options: ProcessIngestionOptions
): Promise<IngestionResult> {
  const { uploadId } = data;

  const active = await store.markProcessing(uploadId);
  if (!active) {
    throw new UnrecoverableIngestionError("Upload is no longer available");
  }

  // Makes retries idempotent: a partial previous attempt for this upload is
  // discarded before re-inserting its staged events. Other generations are
  // never touched.
  await store.clearEvents(uploadId);

  let result: IngestionResult;

  try {
    const stats = await parseJsonlFile(options.filePath, {
      batchSize: options.batchSize ?? getIngestionBatchSize(),
      onBatch: async (events) => {
        await store.insertEvents(uploadId, events);
      },
    });

    result = {
      totalEvents: stats.validEvents,
      malformedLines: stats.malformedLines,
    };
  } catch (error) {
    if (error instanceof NoValidLogEventsError) {
      throw new UnrecoverableIngestionError(
        "No valid log events were found in the uploaded file."
      );
    }
    if (isFileNotFoundError(error)) {
      throw new UnrecoverableIngestionError(
        "Uploaded file is no longer available."
      );
    }
    // A foreign-key violation on log_events means the upload generation was
    // deleted (e.g. investigation deleted while processing). Retrying cannot
    // succeed and must not recreate data.
    if (hasPgErrorCode(error, "23503")) {
      throw new UnrecoverableIngestionError("Upload is no longer available");
    }
    throw error;
  }

  const completed = await store.markCompleted(uploadId, result);
  if (!completed) {
    throw new UnrecoverableIngestionError("Upload is no longer available");
  }

  return result;
}

export async function finalizeIngestionFailure(
  store: IngestionStore,
  uploadId: string,
  error: unknown
): Promise<boolean> {
  return store.markFailed(uploadId, getSafeFailureMessage(error));
}
