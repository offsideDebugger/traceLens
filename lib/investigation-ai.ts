import {
  completeInvestigationRun,
  createInvestigationRun,
  failInvestigationRun,
  markInvestigationRunProcessing,
  type InvestigationRunRow,
} from "@/db/runs";
import { selectEvidenceForInvestigation } from "@/db/evidence";
import type { EvidenceEvent } from "@/lib/evidence-selection";
import type {
  InvestigationRunDto,
  InvestigationRunStatus,
} from "@/lib/investigation-run-dto";
import { buildInvestigationPrompt } from "@/lib/investigation-prompt";
import {
  InvalidModelResponseError,
  parseInvestigationModelResponse,
  verifyAndSanitizeInvestigationResponse,
  type RunConfidence,
} from "@/lib/investigation-response";
import {
  createLlmClient,
  getLlmConfigFromEnv,
  isLlmClientError,
  type LlmClient,
} from "@/lib/llm-client";

export type InvestigationRunFailureCode =
  | "NO_EVIDENCE"
  | "AI_NOT_CONFIGURED"
  | "LLM_TIMEOUT"
  | "LLM_PROVIDER_ERROR"
  | "INVALID_MODEL_RESPONSE";

export type InvestigationRunResult =
  | { ok: true; run: InvestigationRunDto; evidence: EvidenceEvent[] }
  | {
      ok: false;
      code: InvestigationRunFailureCode;
      status: number;
      message: string;
      runId: string;
    };

function normalizeConfidence(value: unknown): RunConfidence {
  if (value === "low" || value === "medium" || value === "high") {
    return value;
  }
  if (typeof value === "number") {
    if (value >= 0.75) return "high";
    if (value >= 0.4) return "medium";
    return "low";
  }
  return "low";
}

export function toInvestigationRunDto(
  row: InvestigationRunRow
): InvestigationRunDto {
  return {
    id: row.id,
    investigationId: row.investigationId,
    question: row.question,
    status: row.status as InvestigationRunStatus,
    summary: row.summary,
    findings: row.findings,
    supportingEventIds: row.supportingEventIds,
    evidenceEventIds: row.evidenceEventIds,
    possibleExplanations: row.hypotheses.map((hypothesis) => ({
      title: hypothesis.title,
      description: hypothesis.description,
      confidence: normalizeConfidence(hypothesis.confidence),
      supportingEventIds: Array.isArray(hypothesis.evidence)
        ? hypothesis.evidence
        : [],
    })),
    confidence:
      row.confidence === null ? null : normalizeConfidence(row.confidence),
    uncertainty: row.uncertainty,
    missingInformation: row.missingInformation,
    recommendedNextSteps: row.recommendedNextSteps,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

async function failRunAndReturn(
  runId: string,
  failure: {
    code: InvestigationRunFailureCode;
    status: number;
    message: string;
  },
  persistedErrorMessage = failure.message
): Promise<InvestigationRunResult> {
  await failInvestigationRun(runId, persistedErrorMessage);
  return {
    ok: false,
    code: failure.code,
    status: failure.status,
    message: failure.message,
    runId,
  };
}

export interface RunInvestigationParams {
  workspaceId: string;
  investigationId: string;
  question: string;
  llmClient?: LlmClient;
}

/**
 * Executes the AI investigation pipeline for one workspace-scoped
 * investigation: ownership check -> run row -> bounded evidence -> prompt ->
 * LLM -> Zod validation -> evidence-ID verification -> persistence.
 *
 * Returns null for unknown or cross-workspace investigations. Providers and
 * model output are never trusted; failures are persisted as FAILED runs.
 */
export async function runInvestigationForWorkspace(
  params: RunInvestigationParams
): Promise<InvestigationRunResult | null> {
  const run = await createInvestigationRun({
    workspaceId: params.workspaceId,
    investigationId: params.investigationId,
    question: params.question,
  });
  if (!run) {
    return null;
  }

  const processing = await markInvestigationRunProcessing(run.id);
  if (!processing) {
    return null;
  }

  const selection = await selectEvidenceForInvestigation(
    params.workspaceId,
    params.investigationId,
    params.question
  );
  if (!selection) {
    await failInvestigationRun(run.id, "Investigation not found.");
    return null;
  }

  if (selection.evidence.length === 0) {
    return failRunAndReturn(
      run.id,
      {
        code: "NO_EVIDENCE",
        status: 422,
        message:
          "No log events are available to investigate in the active upload.",
      },
      "No log events are available in the active upload."
    );
  }

  let prompt: ReturnType<typeof buildInvestigationPrompt>;
  try {
    prompt = buildInvestigationPrompt({
      question: params.question,
      analysis: selection.analysis,
      evidence: selection.evidence,
    });
  } catch (error) {
    console.error("[ai] failed to build investigation prompt:", error);
    return failRunAndReturn(
      run.id,
      {
        code: "LLM_PROVIDER_ERROR",
        status: 500,
        message: "The investigation prompt could not be prepared.",
      },
      "Investigation prompt preparation failed."
    );
  }

  const client =
    params.llmClient ?? createLlmClient(getLlmConfigFromEnv());

  let rawResponse: string;
  try {
    rawResponse = await client.complete({
      systemPrompt: prompt.system,
      userPrompt: prompt.user,
    });
  } catch (error) {
    if (isLlmClientError(error)) {
      if (error.code === "AI_NOT_CONFIGURED") {
        return failRunAndReturn(
          run.id,
          {
            code: "AI_NOT_CONFIGURED",
            status: 503,
            message: "AI investigation is not configured.",
          },
          "AI provider is not configured."
        );
      }
      if (error.code === "LLM_TIMEOUT") {
        return failRunAndReturn(
          run.id,
          {
            code: "LLM_TIMEOUT",
            status: 504,
            message: "The AI provider timed out. Please try again.",
          },
          "AI provider timed out."
        );
      }
    }

    console.error("[ai] LLM provider request failed:", error);
    return failRunAndReturn(
      run.id,
      {
        code: "LLM_PROVIDER_ERROR",
        status: 502,
        message: "The AI provider failed to answer. Please try again.",
      },
      "AI provider request failed."
    );
  }

  let parsedResponse: ReturnType<typeof parseInvestigationModelResponse>;
  try {
    parsedResponse = parseInvestigationModelResponse(rawResponse);
  } catch (error) {
    if (error instanceof InvalidModelResponseError) {
      console.error(
        "[ai] invalid model response:",
        error.issues.length > 0 ? error.issues : error.message
      );
    } else {
      console.error("[ai] failed to parse model response:", error);
    }
    return failRunAndReturn(
      run.id,
      {
        code: "INVALID_MODEL_RESPONSE",
        status: 502,
        message: "The AI returned an invalid response. Please try again.",
      },
      "AI provider returned an invalid structured response."
    );
  }

  const verified = verifyAndSanitizeInvestigationResponse(
    parsedResponse,
    selection.evidence.map((event) => event.id)
  );
  if (verified.removedInvalidReferenceCount > 0) {
    console.warn(
      `[ai] removed ${verified.removedInvalidReferenceCount} invalid evidence reference(s) from run ${run.id}`
    );
  }

  const completed = await completeInvestigationRun(run.id, {
    summary: verified.summary,
    findings: verified.findings,
    supportingEventIds: verified.supportingEventIds,
    evidenceEventIds: selection.evidence.map((event) => event.id),
    hypotheses: verified.possibleExplanations.map((explanation) => ({
      title: explanation.title,
      description: explanation.description,
      confidence: explanation.confidence,
      evidence: explanation.supportingEventIds,
    })),
    confidence: verified.confidence,
    uncertainty: verified.uncertainty,
    missingInformation: verified.missingInformation,
    recommendedNextSteps: verified.recommendedNextSteps,
  });

  if (!completed) {
    throw new Error("Investigation run could not be completed");
  }

  return {
    ok: true,
    run: toInvestigationRunDto(completed),
    evidence: selection.evidence,
  };
}
