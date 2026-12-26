import { and, desc, inArray, eq } from "drizzle-orm";
import db from "@/db/dbClient";
import { getInvestigationForWorkspace } from "@/db/investigations";
import { investigationRuns } from "@/db/schema";

export type InvestigationRunRow = typeof investigationRuns.$inferSelect;
export type InvestigationRunStatus = InvestigationRunRow["status"];
export type RunConfidence = "low" | "medium" | "high";

const NON_TERMINAL_RUN_STATUSES = ["PENDING", "PROCESSING"] as const;

export interface RunHypothesis {
  title: string;
  description: string;
  confidence?: number | RunConfidence;
  evidence?: string[];
}

export interface RunFinding {
  statement: string;
  supportingEventIds: string[];
}

/**
 * Creates a run only when the investigation belongs to the workspace. Returns
 * null for unknown or cross-workspace investigations so the id alone can never
 * be used to persist a run.
 */
export async function createInvestigationRun(params: {
  workspaceId: string;
  investigationId: string;
  question: string;
}): Promise<InvestigationRunRow | null> {
  const investigation = await getInvestigationForWorkspace(
    params.workspaceId,
    params.investigationId
  );
  if (!investigation) {
    return null;
  }

  const [run] = await db
    .insert(investigationRuns)
    .values({
      investigationId: params.investigationId,
      question: params.question,
      status: "PENDING",
    })
    .returning();

  if (!run) {
    throw new Error("Failed to create investigation run");
  }

  return run;
}

export async function markInvestigationRunProcessing(
  runId: string
): Promise<boolean> {
  const rows = await db
    .update(investigationRuns)
    .set({ status: "PROCESSING" })
    .where(
      and(
        eq(investigationRuns.id, runId),
        inArray(investigationRuns.status, [...NON_TERMINAL_RUN_STATUSES])
      )
    )
    .returning({ id: investigationRuns.id });

  return rows.length > 0;
}

export interface CompleteInvestigationRunInput {
  summary: string;
  findings: RunFinding[];
  supportingEventIds: string[];
  evidenceEventIds: string[];
  hypotheses: RunHypothesis[];
  confidence: RunConfidence;
  uncertainty: string;
  missingInformation: string[];
  recommendedNextSteps: string[];
}

export async function completeInvestigationRun(
  runId: string,
  input: CompleteInvestigationRunInput
): Promise<InvestigationRunRow | null> {
  const [run] = await db
    .update(investigationRuns)
    .set({
      status: "COMPLETED",
      summary: input.summary,
      findings: input.findings,
      supportingEventIds: input.supportingEventIds,
      evidenceEventIds: input.evidenceEventIds,
      hypotheses: input.hypotheses,
      confidence: input.confidence,
      uncertainty: input.uncertainty,
      missingInformation: input.missingInformation,
      recommendedNextSteps: input.recommendedNextSteps,
      errorMessage: null,
      finishedAt: new Date(),
    })
    .where(
      and(
        eq(investigationRuns.id, runId),
        inArray(investigationRuns.status, [...NON_TERMINAL_RUN_STATUSES])
      )
    )
    .returning();

  return run ?? null;
}

export async function failInvestigationRun(
  runId: string,
  errorMessage: string
): Promise<InvestigationRunRow | null> {
  const [run] = await db
    .update(investigationRuns)
    .set({
      status: "FAILED",
      errorMessage,
      finishedAt: new Date(),
    })
    .where(
      and(
        eq(investigationRuns.id, runId),
        inArray(investigationRuns.status, [...NON_TERMINAL_RUN_STATUSES])
      )
    )
    .returning();

  return run ?? null;
}

/**
 * Lists recent runs for a workspace-scoped investigation, newest first.
 * Returns null for unknown or cross-workspace investigations.
 */
export async function listInvestigationRunsForWorkspace(
  workspaceId: string,
  investigationId: string,
  limit = 20
): Promise<InvestigationRunRow[] | null> {
  const investigation = await getInvestigationForWorkspace(
    workspaceId,
    investigationId
  );
  if (!investigation) {
    return null;
  }

  const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 50);
  return db
    .select()
    .from(investigationRuns)
    .where(eq(investigationRuns.investigationId, investigationId))
    .orderBy(desc(investigationRuns.createdAt), desc(investigationRuns.id))
    .limit(safeLimit);
}

export async function getInvestigationRunById(
  runId: string
): Promise<InvestigationRunRow | null> {
  const [run] = await db
    .select()
    .from(investigationRuns)
    .where(eq(investigationRuns.id, runId))
    .limit(1);

  return run ?? null;
}
