import { readdir, stat } from "node:fs/promises";
import {
  failUploadById,
  getUploadsByStorageKeys,
  listNonTerminalUploads,
  type InvestigationUploadRow,
} from "@/db/uploads";
import {
  enqueueIngestionJob,
  getIngestionJobId,
  getIngestionQueue,
} from "@/lib/queue";
import {
  deleteUploadedFile,
  getUploadDir,
  isGeneratedUploadStorageKey,
  resolveUploadPath,
} from "@/lib/storage";

const PROCESSING_MISSING_JOB_GRACE_MS = 5 * 60 * 1000;
// Grace period before an unreferenced upload file is considered orphaned. It
// protects the small window between streaming a file to disk and claiming the
// upload row in the API route.
export const ORPHAN_UPLOAD_FILE_GRACE_MS = 10 * 60 * 1000;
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

export interface SweepUploadFilesOptions {
  now?: Date;
}

/**
 * Removes leftover temp files from UPLOAD_DIR:
 * - files referenced by a terminal (COMPLETED/FAILED) upload row whose cleanup
 *   failed earlier (e.g. crash or transient filesystem error);
 * - files matching the generated storage key format with no upload row once
 *   they are older than the orphan grace period (e.g. crash between streaming
 *   and claim, or deletion races).
 * Files referenced by PENDING/PROCESSING rows and unrelated files are kept.
 */
export async function sweepUploadFiles(
  options: SweepUploadFilesOptions = {}
): Promise<void> {
  const nowMs = (options.now ?? new Date()).getTime();
  const uploadDir = getUploadDir();

  let entries: string[];
  try {
    entries = await readdir(uploadDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }

  const generatedKeys = entries.filter(isGeneratedUploadStorageKey);
  if (generatedKeys.length === 0) {
    return;
  }

  let rows: Awaited<ReturnType<typeof getUploadsByStorageKeys>>;
  try {
    rows = await getUploadsByStorageKeys(generatedKeys);
  } catch (error) {
    console.error("[reconciler] Failed to load upload rows for file sweep:", error);
    return;
  }

  const rowByKey = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (row.storageKey) {
      rowByKey.set(row.storageKey, row);
    }
  }

  for (const storageKey of generatedKeys) {
    try {
      const row = rowByKey.get(storageKey);
      if (row?.status === "PENDING" || row?.status === "PROCESSING") {
        continue;
      }

      if (!row) {
        const fileStat = await stat(resolveUploadPath(storageKey));
        if (nowMs - fileStat.mtimeMs < ORPHAN_UPLOAD_FILE_GRACE_MS) {
          continue;
        }
      }

      await deleteUploadedFile(storageKey);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      console.error(
        `[reconciler] Failed to sweep upload file ${storageKey}:`,
        error
      );
    }
  }
}

/**
 * Small self-healing pass for durable PENDING/PROCESSING rows:
 * - re-enqueues PENDING uploads whose deterministic job is missing;
 * - finalizes rows whose BullMQ job is already terminal (e.g. failure status
 *   persistence failed during the final attempt);
 * - finalizes orphaned PROCESSING rows whose job has been gone beyond a grace
 *   period;
 * - sweeps terminal/orphaned temp files from UPLOAD_DIR.
 */
export async function reconcileIngestionState(): Promise<void> {
  try {
    await sweepUploadFiles();
  } catch (error) {
    console.error("[reconciler] Upload file sweep failed:", error);
  }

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
          await enqueueIngestionJob({
            uploadId: upload.id,
            ...(upload.storageKey ? { storageKey: upload.storageKey } : {}),
          });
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
