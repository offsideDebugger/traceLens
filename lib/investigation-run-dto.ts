import type { EvidenceEvent } from "@/lib/evidence-selection";
import type { RunConfidence } from "@/lib/investigation-response";

export type InvestigationRunStatus =
  | "PENDING"
  | "PROCESSING"
  | "COMPLETED"
  | "FAILED";

export interface InvestigationFindingDto {
  statement: string;
  supportingEventIds: string[];
}

export interface InvestigationExplanationDto {
  title: string;
  description: string;
  confidence: RunConfidence;
  supportingEventIds: string[];
}

export interface InvestigationRunDto {
  id: string;
  investigationId: string;
  question: string;
  status: InvestigationRunStatus;
  summary: string | null;
  findings: InvestigationFindingDto[];
  supportingEventIds: string[];
  evidenceEventIds: string[];
  possibleExplanations: InvestigationExplanationDto[];
  confidence: RunConfidence | null;
  uncertainty: string | null;
  missingInformation: string[];
  recommendedNextSteps: string[];
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface InvestigationRunResponse {
  run: InvestigationRunDto;
  evidence: EvidenceEvent[];
}
