import { randomUUID } from "node:crypto";
import {
  getInvestigationForWorkspace,
  getInvestigationViewForWorkspace,
} from "@/db/investigations";
import {
  claimInvestigationUpload,
  getInProgressUploadForInvestigation,
} from "@/db/uploads";
import {
  errorResponse,
  handleRouteError,
  notFoundResponse,
  unauthenticatedResponse,
} from "@/lib/api";
import { authenticateRequest, rejectCrossOriginRequest } from "@/lib/auth";
import { toInvestigationDto } from "@/lib/investigation-dto";
import { enqueueIngestionJob, getIngestionJobId } from "@/lib/queue";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import {
  deleteUploadedFile,
  storeUpload,
  UploadValidationError,
  type StoredUpload,
} from "@/lib/storage";
import { isUuid } from "@/lib/validation";

async function cleanupUpload(storageKey: string, context: string): Promise<void> {
  await deleteUploadedFile(storageKey).catch((error) => {
    console.error(`[api] Failed to clean up upload (${context}):`, error);
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  let storedUpload: StoredUpload | null = null;
  let claimed = false;

  try {
    const csrfResponse = rejectCrossOriginRequest(request);
    if (csrfResponse) {
      return csrfResponse;
    }

    const auth = await authenticateRequest(request);
    if (!auth) {
      return unauthenticatedResponse();
    }

    const { id } = await context.params;

    if (!isUuid(id)) {
      return notFoundResponse();
    }

    const workspaceId = auth.workspaceId;
    const existing = await getInvestigationForWorkspace(workspaceId, id);
    if (!existing) {
      return notFoundResponse();
    }

    const uploadLimit = await checkRateLimit("upload", workspaceId);
    if (!uploadLimit.allowed) {
      return rateLimitResponse(uploadLimit);
    }

    // Fast-path rejection; correctness comes from the atomic claim below.
    if (await getInProgressUploadForInvestigation(id)) {
      return errorResponse(
        409,
        "ALREADY_PROCESSING",
        "This investigation is already processing an upload"
      );
    }

    const uploadId = randomUUID();

    try {
      storedUpload = await storeUpload(request, id, uploadId);
    } catch (error) {
      if (error instanceof UploadValidationError) {
        return errorResponse(error.statusCode, error.code, error.message);
      }
      throw error;
    }

    const claim = await claimInvestigationUpload({
      workspaceId,
      investigationId: id,
      uploadId,
      filename: storedUpload.originalFilename,
      storageKey: storedUpload.storageKey,
    });

    if (claim.outcome === "not_found") {
      await cleanupUpload(storedUpload.storageKey, "investigation not found");
      return notFoundResponse();
    }

    if (claim.outcome === "conflict") {
      await cleanupUpload(storedUpload.storageKey, "concurrent upload conflict");
      return errorResponse(
        409,
        "ALREADY_PROCESSING",
        "This investigation is already processing an upload"
      );
    }

    claimed = true;

    let jobId = getIngestionJobId(uploadId);
    try {
      const enqueued = await enqueueIngestionJob({
        uploadId,
        storageKey: storedUpload.storageKey,
      });
      jobId = enqueued.jobId;
    } catch (queueError) {
      // The upload row and file are durable. Do not roll back or delete them:
      // reconciliation idempotently enqueues the same deterministic job ID.
      console.error(
        `[api] Failed to enqueue ingestion job for upload ${uploadId}:`,
        queueError
      );
    }

    const view = await getInvestigationViewForWorkspace(workspaceId, id);
    if (!view) {
      await cleanupUpload(storedUpload.storageKey, "investigation deleted");
      return notFoundResponse();
    }

    return Response.json(
      {
        investigation: toInvestigationDto(view),
        jobId,
      },
      { status: 202 }
    );
  } catch (error) {
    if (storedUpload && !claimed) {
      await cleanupUpload(storedUpload.storageKey, "request error");
    }
    return handleRouteError("POST /api/investigations/:id/upload", error);
  }
}
