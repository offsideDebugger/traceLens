import { z } from "zod";

export const RUN_CONFIDENCE_VALUES = ["low", "medium", "high"] as const;
export type RunConfidence = (typeof RUN_CONFIDENCE_VALUES)[number];

const eventIdSchema = z.string().trim().min(1).max(100);
const confidenceSchema = z.enum(RUN_CONFIDENCE_VALUES);

export const investigationModelResponseSchema = z.object({
  summary: z.string().trim().min(1).max(2000),
  findings: z
    .array(
      z.object({
        statement: z.string().trim().min(1).max(800),
        supportingEventIds: z.array(eventIdSchema).max(10),
      })
    )
    .min(1)
    .max(6),
  supportingEventIds: z.array(eventIdSchema).max(24),
  possibleExplanations: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().min(1).max(800),
        confidence: confidenceSchema,
        supportingEventIds: z.array(eventIdSchema).max(10),
      })
    )
    .max(4),
  confidence: confidenceSchema,
  uncertainty: z.string().trim().min(1).max(1200),
  missingInformation: z.array(z.string().trim().min(1).max(500)).max(6),
  recommendedNextSteps: z.array(z.string().trim().min(1).max(500)).max(6),
});

export type InvestigationModelResponse = z.infer<
  typeof investigationModelResponseSchema
>;

export interface VerifiedFinding {
  statement: string;
  supportingEventIds: string[];
}

export interface VerifiedExplanation {
  title: string;
  description: string;
  confidence: RunConfidence;
  supportingEventIds: string[];
}

export interface VerifiedInvestigationResult {
  summary: string;
  findings: VerifiedFinding[];
  supportingEventIds: string[];
  possibleExplanations: VerifiedExplanation[];
  confidence: RunConfidence;
  uncertainty: string;
  missingInformation: string[];
  recommendedNextSteps: string[];
  removedInvalidReferenceCount: number;
}

export class InvalidModelResponseError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(message);
    this.name = "InvalidModelResponseError";
    this.issues = issues;
  }
}

/**
 * Parses and validates raw model output. JSON code fences are tolerated, but
 * any malformed JSON or schema violation is rejected.
 */
export function parseInvestigationModelResponse(
  raw: string
): InvestigationModelResponse {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new InvalidModelResponseError("Model returned an empty response");
  }

  let candidate = raw.trim();
  const fenced = candidate.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) {
    candidate = fenced[1].trim();
  }

  let json: unknown;
  try {
    json = JSON.parse(candidate);
  } catch {
    throw new InvalidModelResponseError("Model response was not valid JSON");
  }

  const parsed = investigationModelResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvalidModelResponseError(
      "Model response did not match the required schema",
      parsed.error.issues.map((issue) => {
        const path = issue.path.join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      })
    );
  }

  return parsed.data;
}

function dedupe(values: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function appendUncertaintyNote(uncertainty: string, note: string): string {
  const combined = uncertainty ? `${uncertainty} ${note}` : note;
  if (combined.length <= 1200) {
    return combined;
  }
  return `${combined.slice(0, 1199)}…`;
}

/**
 * Verifies every event ID referenced by the model against the selected
 * evidence set. Unknown IDs (fabricated or from another investigation) are
 * removed from all lists, and unsupported answers are downgraded to low
 * confidence with an explicit uncertainty note.
 */
export function verifyAndSanitizeInvestigationResponse(
  response: InvestigationModelResponse,
  selectedEvidenceIds: Iterable<string>
): VerifiedInvestigationResult {
  const allowed = new Set(selectedEvidenceIds);
  const removedIds = new Set<string>();

  const filterIds = (ids: string[]): string[] => {
    const valid: string[] = [];
    for (const id of ids) {
      if (allowed.has(id)) {
        valid.push(id);
      } else {
        removedIds.add(id);
      }
    }
    return dedupe(valid);
  };

  const topLevelSupportingIds = filterIds(response.supportingEventIds);

  const findings: VerifiedFinding[] = response.findings.map((finding) => ({
    statement: finding.statement,
    supportingEventIds: filterIds(finding.supportingEventIds),
  }));

  const explanations: VerifiedExplanation[] = response.possibleExplanations.map(
    (explanation) => ({
      title: explanation.title,
      description: explanation.description,
      confidence: explanation.confidence,
      supportingEventIds: filterIds(explanation.supportingEventIds),
    })
  );

  const allVerifiedSupportingIds = dedupe([
    ...topLevelSupportingIds,
    ...findings.flatMap((finding) => finding.supportingEventIds),
    ...explanations.flatMap((explanation) => explanation.supportingEventIds),
  ]);

  const removedInvalidReferenceCount = removedIds.size;
  const unsupportedExplanationCount = explanations.filter(
    (explanation) => explanation.supportingEventIds.length === 0
  ).length;
  const hasFindingEvidence = findings.some(
    (finding) => finding.supportingEventIds.length > 0
  );

  let confidence: RunConfidence = response.confidence;
  let uncertainty = response.uncertainty;

  if (removedInvalidReferenceCount > 0) {
    uncertainty = appendUncertaintyNote(
      uncertainty,
      `${removedInvalidReferenceCount} referenced event ID${
        removedInvalidReferenceCount === 1 ? " was" : "s were"
      } not present in the selected evidence and ${
        removedInvalidReferenceCount === 1 ? "was" : "were"
      } removed.`
    );
    confidence = "low";
  }

  if (allVerifiedSupportingIds.length === 0) {
    uncertainty = appendUncertaintyNote(
      uncertainty,
      "No cited evidence IDs could be verified against the selected evidence, so this answer is unsupported and should be treated as a low-confidence hypothesis."
    );
    confidence = "low";
  } else if (!hasFindingEvidence) {
    uncertainty = appendUncertaintyNote(
      uncertainty,
      "The findings do not cite a verified supporting event directly; treat them as interpretations of the broader evidence."
    );
    confidence = "low";
  }

  if (unsupportedExplanationCount > 0) {
    uncertainty = appendUncertaintyNote(
      uncertainty,
      `${unsupportedExplanationCount} possible explanation${
        unsupportedExplanationCount === 1 ? " has" : "s have"
      } no verified supporting event ID and should be treated as speculative.`
    );
  }

  return {
    summary: response.summary,
    findings,
    supportingEventIds: allVerifiedSupportingIds,
    possibleExplanations: explanations,
    confidence,
    uncertainty,
    missingInformation: response.missingInformation,
    recommendedNextSteps: response.recommendedNextSteps,
    removedInvalidReferenceCount,
  };
}
