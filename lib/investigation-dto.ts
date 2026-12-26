import type { InvestigationView } from "@/db/investigations";
import type { InvestigationUploadRow } from "@/db/uploads";
import { getMaxUploadBytes } from "@/lib/storage";

export type InvestigationDisplayStatus =
  | "PENDING"
  | "PROCESSING"
  | "COMPLETED"
  | "FAILED";

export interface UploadAttemptDto {
  id: string;
  status: InvestigationUploadRow["status"];
  filename: string;
  errorMessage: string | null;
}

export interface InvestigationDto {
  id: string;
  name: string;
  status: InvestigationDisplayStatus;
  filename: string | null;
  totalEvents: number;
  malformedLines: number;
  errorMessage: string | null;
  maxUploadBytes: number;
  latestUpload: UploadAttemptDto | null;
  createdAt: string;
}

export interface InvestigationStatusDto {
  id: string;
  status: InvestigationDisplayStatus;
  totalEvents: number;
  filename: string | null;
  malformedLines: number;
  errorMessage: string | null;
  maxUploadBytes: number;
  latestUpload: UploadAttemptDto | null;
}

function toUploadAttemptDto(
  upload: InvestigationUploadRow | null
): UploadAttemptDto | null {
  if (!upload) {
    return null;
  }

  return {
    id: upload.id,
    status: upload.status,
    filename: upload.filename,
    errorMessage: upload.errorMessage,
  };
}

function deriveStatus(
  activeUpload: InvestigationUploadRow | null,
  latestUpload: InvestigationUploadRow | null
): InvestigationDisplayStatus {
  if (
    latestUpload &&
    (latestUpload.status === "PENDING" || latestUpload.status === "PROCESSING")
  ) {
    return "PROCESSING";
  }

  if (activeUpload) {
    return "COMPLETED";
  }

  if (latestUpload?.status === "FAILED") {
    return "FAILED";
  }

  if (latestUpload?.status === "COMPLETED") {
    return "COMPLETED";
  }

  return "PENDING";
}

function getSummary(view: InvestigationView) {
  const { activeUpload, latestUpload } = view;
  const snapshot = activeUpload ?? latestUpload;
  const failedAttempt =
    !activeUpload && latestUpload?.status === "FAILED" ? latestUpload : null;

  return {
    status: deriveStatus(activeUpload, latestUpload),
    filename: snapshot?.filename ?? null,
    totalEvents: snapshot?.totalEvents ?? 0,
    malformedLines: snapshot?.malformedLines ?? 0,
    errorMessage: failedAttempt?.errorMessage ?? null,
    latestUpload: toUploadAttemptDto(latestUpload),
  };
}

export function toInvestigationDto(view: InvestigationView): InvestigationDto {
  const { investigation } = view;
  return {
    id: investigation.id,
    name: investigation.name,
    ...getSummary(view),
    maxUploadBytes: getMaxUploadBytes(),
    createdAt: investigation.createdAt.toISOString(),
  };
}

export function toInvestigationStatusDto(
  view: InvestigationView
): InvestigationStatusDto {
  return {
    id: view.investigation.id,
    ...getSummary(view),
    maxUploadBytes: getMaxUploadBytes(),
  };
}
