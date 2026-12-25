import {
  failUploadById,
  listNonTerminalUploads,
  type InvestigationUploadRow,
} from "@/db/uploads";
import {
  enqueueIngestionJob,
  getIngestionJobId,
  getIngestionQueue,
} from "@/lib/queue";
import { deleteUploadedFile } from "@/lib/storage";

const PROCESSING_MISSING_JOB_GRACE_MS = 5 * 60 * 1000;
const SAFE_RECONCILED_FAILURE_MESSAGE =
  "Log processing failed. Please try again or upload a different file.";

async function cleanupTerminalUploadFile(
  upload: InvestigationUploadRow
): Promise<void> {
  if (!upload.storageKey) {
    return;
  }

  try {
    await deleteUploadedFile(upload.storageKey);
  } catch (error) {
    console.error(
      `[reconciler] Failed to clean up upload ${upload.id}:`,
      error
    );
  }
}

async function finalizeFailedUpload(
  upload: InvestigationUploadRow
): Promise<void> {
  // Persist terminal state first. The temp file is only removed if this
  // transaction succeeded.
  const markedFailed = await failUploadById(
    upload.id,
    SAFE_RECONCILED_FAILURE_MESSAGE
  );

  if (markedFailed) {
    await cleanupTerminalUploadFile(upload);
  }
}

/**
 * Small self-healing pass for durable PENDING/PROCESSING rows:
 * - re-enqueues PENDING uploads whose deterministic job is missing;
 * - finalizes rows whose BullMQ job is already terminal (e.g. failure status
 *   persistence failed during the final attempt);
 * - finalizes orphaned PROCESSING rows whose job has been gone beyond a grace
 *   period.
 */
export async function reconcileIngestionState(): Promise<void> {
  const uploads = await listNonTerminalUploads();
  if (uploads.length === 0) {
    return;
  }

  const queue = getIngestionQueue();

  for (const upload of uploads) {
    try {
      const job = await queue.getJob(getIngestionJobId(upload.id));

      if (!job) {
        if (upload.status === "PENDING") {
          await enqueueIngestionJob({ uploadId: upload.id });
          continue;
        }

        const referenceTime = upload.startedAt ?? upload.createdAt;
        if (
          Date.now() - referenceTime.getTime() >
          PROCESSING_MISSING_JOB_GRACE_MS
        ) {
          await finalizeFailedUpload(upload);
        }
        continue;
      }

      const state = await job.getState();
      if (state === "failed" || state === "completed") {
        await finalizeFailedUpload(upload);
      }
    } catch (error) {
      // Leave the row/file untouched and retry on the next reconciliation pass.
      console.error(
        `[reconciler] Failed to reconcile upload ${upload.id}:`,
        error
      );
    }
  }
}
