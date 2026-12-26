import "dotenv/config";

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, sql } from "drizzle-orm";
import type { ParsedLogEvent } from "@/lib/log-parser";
import type { LlmClient } from "@/lib/llm-client";

let dbAvailable = false;
let db: (typeof import("@/db/dbClient"))["default"] | null = null;

if (process.env.DATABASE_URL) {
  try {
    const dbModule = await import("@/db/dbClient");
    await dbModule.default.execute(sql`select 1`);
    db = dbModule.default;
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
}

function event(
  timestamp: string | Date,
  message: string,
  level: ParsedLogEvent["level"] = "ERROR",
  metadata: Record<string, unknown> = {}
): ParsedLogEvent {
  return {
    timestamp: new Date(timestamp),
    level,
    service: "api",
    message,
    metadata,
  };
}

async function withInvestigations(
  run: (ctx: {
    workspaceId: string;
    otherWorkspaceId: string;
    investigationId: string;
    otherInvestigationId: string;
  }) => Promise<void>
): Promise<void> {
  const { workspaces } = await import("@/db/schema");
  const { createInvestigation } = await import("@/db/investigations");

  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  await db!
    .insert(workspaces)
    .values([{ id: workspaceId }, { id: otherWorkspaceId }]);
  const investigation = await createInvestigation(
    workspaceId,
    "AI investigation DB test"
  );
  const otherInvestigation = await createInvestigation(
    workspaceId,
    "Other investigation DB test"
  );

  try {
    await run({
      workspaceId,
      otherWorkspaceId,
      investigationId: investigation.id,
      otherInvestigationId: otherInvestigation.id,
    });
  } finally {
    const { investigations } = await import("@/db/schema");
    await db!
      .delete(investigations)
      .where(
        sql`${investigations.workspaceId} in (${workspaceId}, ${otherWorkspaceId})`
      );
    await db!
      .delete(workspaces)
      .where(sql`${workspaces.id} in (${workspaceId}, ${otherWorkspaceId})`);
  }
}

async function createActiveUpload(
  workspaceId: string,
  investigationId: string,
  events: ParsedLogEvent[]
): Promise<string> {
  const {
    claimInvestigationUpload,
    markUploadProcessing,
    insertUploadLogEvents,
    completeUploadById,
  } = await import("@/db/uploads");
  const uploadId = randomUUID();
  const claim = await claimInvestigationUpload({
    workspaceId,
    investigationId,
    uploadId,
    filename: "investigation.jsonl",
    storageKey: `investigation-${uploadId}.jsonl`,
  });
  if (claim.outcome !== "claimed") {
    throw new Error(`Could not claim upload: ${claim.outcome}`);
  }
  await markUploadProcessing(uploadId);
  await insertUploadLogEvents(uploadId, events);
  const completed = await completeUploadById(uploadId, {
    totalEvents: events.length,
    malformedLines: 0,
  });
  if (!completed) {
    throw new Error("Could not complete upload");
  }
  return uploadId;
}

async function getEventIdsForUpload(uploadId: string): Promise<string[]> {
  const { logEvents } = await import("@/db/schema");
  const rows = await db!
    .select({ id: logEvents.id })
    .from(logEvents)
    .where(sql`${logEvents.uploadId} = ${uploadId}`)
    .orderBy(sql`${logEvents.timestamp} asc`);
  return rows.map((row) => row.id);
}

function mockLlmClient(
  complete: LlmClient["complete"]
): LlmClient {
  return { complete };
}

function modelResponse(citingIds: string[], fabricatedIds: string[] = []) {
  return JSON.stringify({
    summary: "The selected events associate the failure with the spike window.",
    findings: [
      {
        statement: "The selected error occurred around the spike.",
        supportingEventIds: [...citingIds, ...fabricatedIds],
      },
    ],
    supportingEventIds: [...citingIds, ...fabricatedIds],
    possibleExplanations: [
      {
        title: "Upstream dependency issue",
        description:
          "The failures may be associated with an upstream dependency issue, but this is a hypothesis.",
        confidence: "medium",
        supportingEventIds: citingIds,
      },
    ],
    confidence: "medium",
    uncertainty: "Only a bounded subset of events was reviewed.",
    missingInformation: ["Dependency latency metrics"],
    recommendedNextSteps: ["Check dependency health around the spike"],
  });
}

function extractEvidenceFromPrompt(userPrompt: string): unknown {
  const marker = "SELECTED EVIDENCE (cite only IDs present in this list):\n";
  const start = userPrompt.indexOf(marker);
  const end = userPrompt.indexOf("\n\nAnswer the question", start);
  if (start === -1 || end === -1) {
    return null;
  }
  return JSON.parse(userPrompt.slice(start + marker.length, end));
}

describe.skipIf(!dbAvailable)("AI investigation evidence and runs", () => {
  test("empty investigation selects no evidence and persists a failed run without calling the LLM", async () => {
    const { selectEvidenceForInvestigation } = await import("@/db/evidence");
    const { runInvestigationForWorkspace } = await import(
      "@/lib/investigation-ai"
    );

    await withInvestigations(async ({ workspaceId, investigationId }) => {
      const selection = await selectEvidenceForInvestigation(
        workspaceId,
        investigationId,
        "Why did errors increase?"
      );
      expect(selection).not.toBeNull();
      expect(selection?.evidence).toEqual([]);

      let calls = 0;
      const result = await runInvestigationForWorkspace({
        workspaceId,
        investigationId,
        question: "Why did errors increase?",
        llmClient: mockLlmClient(async () => {
          calls += 1;
          return modelResponse([]);
        }),
      });

      expect(calls).toBe(0);
      expect(result).not.toBeNull();
      expect(result?.ok).toBe(false);
      if (result && !result.ok) {
        expect(result.code).toBe("NO_EVIDENCE");
        expect(result.status).toBe(422);
        const { getInvestigationRunById } = await import("@/db/runs");
        const run = await getInvestigationRunById(result.runId);
        expect(run?.status).toBe("FAILED");
        expect(run?.errorMessage).toContain("No log events");
        expect(run?.finishedAt).not.toBeNull();
      }
    });
  });

  test("bounded evidence prefers relevant events, preserves IDs/timestamps, and excludes other investigations", async () => {
    const { selectEvidenceForInvestigation } = await import("@/db/evidence");
    const {
      MAX_EVIDENCE_CONTEXT_CHARS,
      MAX_EVIDENCE_EVENTS,
      MAX_EVIDENCE_MESSAGE_CHARS,
    } = await import("@/lib/evidence-selection");

    await withInvestigations(
      async ({
        workspaceId,
        otherWorkspaceId,
        investigationId,
        otherInvestigationId,
      }) => {
        const base = Date.UTC(2024, 0, 15, 10, 0, 0);
        const targetEvents: ParsedLogEvent[] = [
          event(
            new Date(base),
            "Payment gateway timeout for order 12345",
            "ERROR",
            { payload: "x".repeat(5000), nested: { detail: "y".repeat(5000) } }
          ),
          ...Array.from({ length: 80 }, (_, index) =>
            event(
              new Date(base + (index + 1) * 1000),
              `Heartbeat ok ${index}`,
              "INFO",
              { blob: "z".repeat(2000) }
            )
          ),
        ];
        const uploadId = await createActiveUpload(
          workspaceId,
          investigationId,
          targetEvents
        );
        const targetIds = new Set(await getEventIdsForUpload(uploadId));

        const otherUploadId = await createActiveUpload(
          workspaceId,
          otherInvestigationId,
          [event(new Date(base), "Unrelated order failure 999", "ERROR")]
        );
        const otherIds = new Set(await getEventIdsForUpload(otherUploadId));

        const selection = await selectEvidenceForInvestigation(
          workspaceId,
          investigationId,
          "Why did payment timeout errors spike?"
        );

        expect(selection).not.toBeNull();
        const evidence = selection?.evidence ?? [];
        expect(evidence.length).toBeGreaterThan(0);
        expect(evidence.length).toBeLessThanOrEqual(MAX_EVIDENCE_EVENTS);
        expect(JSON.stringify(evidence).length).toBeLessThanOrEqual(
          MAX_EVIDENCE_CONTEXT_CHARS
        );
        expect(evidence[0]?.message).toContain("Payment gateway timeout");
        expect(evidence[0]?.timestamp).toBe(new Date(base).toISOString());
        expect(evidence.every((item) => targetIds.has(item.id))).toBe(true);
        expect(evidence.some((item) => otherIds.has(item.id))).toBe(false);
        expect(
          evidence.every(
            (item) => item.message.length <= MAX_EVIDENCE_MESSAGE_CHARS
          )
        ).toBe(true);

        expect(
          await selectEvidenceForInvestigation(
            otherWorkspaceId,
            investigationId,
            "payment"
          )
        ).toBeNull();
        expect(
          await selectEvidenceForInvestigation(
            workspaceId,
            otherInvestigationId,
            "payment"
          )
        ).not.toBeNull();
      }
    );
  });

  test("valid mocked LLM output is validated, verified, persisted, and prompts stay bounded", async () => {
    const { runInvestigationForWorkspace } = await import(
      "@/lib/investigation-ai"
    );
    const { getInvestigationRunById } = await import("@/db/runs");
    const { MAX_EVIDENCE_EVENTS } = await import("@/lib/evidence-selection");
    const { MAX_PROMPT_TOTAL_CHARS } = await import(
      "@/lib/investigation-prompt"
    );

    await withInvestigations(async ({ workspaceId, investigationId }) => {
      const base = Date.UTC(2024, 0, 15, 10, 0, 0);
      const events = Array.from({ length: 60 }, (_, index) =>
        event(
          new Date(base + index * 500),
          index % 3 === 0
            ? `Payment gateway timeout for order ${1000 + index}`
            : `Heartbeat ${index}`,
          index % 3 === 0 ? "ERROR" : "INFO"
        )
      );
      const uploadId = await createActiveUpload(
        workspaceId,
        investigationId,
        events
      );
      const eventIds = await getEventIdsForUpload(uploadId);

      let capturedSystem = "";
      let capturedUser = "";
      const result = await runInvestigationForWorkspace({
        workspaceId,
        investigationId,
        question: "Why did payment errors increase?",
        llmClient: mockLlmClient(async (request) => {
          capturedSystem = request.systemPrompt;
          capturedUser = request.userPrompt;
          return modelResponse([eventIds[0]!]);
        }),
      });

      expect(capturedSystem.length).toBeGreaterThan(0);
      expect(capturedSystem.length + capturedUser.length).toBeLessThanOrEqual(
        MAX_PROMPT_TOTAL_CHARS
      );
      const promptEvidence = extractEvidenceFromPrompt(capturedUser) as unknown[];
      expect(Array.isArray(promptEvidence)).toBe(true);
      expect(promptEvidence.length).toBeGreaterThan(0);
      expect(promptEvidence.length).toBeLessThanOrEqual(MAX_EVIDENCE_EVENTS);

      expect(result).not.toBeNull();
      expect(result?.ok).toBe(true);
      if (result && result.ok) {
        expect(result.run.status).toBe("COMPLETED");
        expect(result.run.summary).toContain("selected events");
        expect(result.run.findings).toHaveLength(1);
        expect(result.run.supportingEventIds).toContain(eventIds[0]!);
        expect(result.run.evidenceEventIds).toEqual(
          result.evidence.map((item) => item.id)
        );
        expect(result.run.possibleExplanations[0]?.supportingEventIds).toEqual([
          eventIds[0]!,
        ]);
        expect(result.run.confidence).toBe("medium");
        expect(result.run.finishedAt).not.toBeNull();

        const persisted = await getInvestigationRunById(result.run.id);
        expect(persisted?.status).toBe("COMPLETED");
        expect(persisted?.summary).toBe(result.run.summary);
        expect(persisted?.supportingEventIds).toContain(eventIds[0]!);
        expect(persisted?.evidenceEventIds.length).toBe(result.evidence.length);
        expect(persisted?.findings[0]?.statement).toContain("selected error");
      }
    });
  });

  test("fabricated and foreign event IDs are removed before persistence", async () => {
    const { runInvestigationForWorkspace } = await import(
      "@/lib/investigation-ai"
    );
    const { getInvestigationRunById } = await import("@/db/runs");

    await withInvestigations(
      async ({
        workspaceId,
        investigationId,
        otherInvestigationId,
      }) => {
        const uploadId = await createActiveUpload(
          workspaceId,
          investigationId,
          [event("2024-01-15T10:00:00Z", "Payment gateway timeout for order 42")]
        );
        const [validId] = await getEventIdsForUpload(uploadId);

        const otherUploadId = await createActiveUpload(
          workspaceId,
          otherInvestigationId,
          [event("2024-01-15T10:00:00Z", "Other investigation failure")]
        );
        const [foreignId] = await getEventIdsForUpload(otherUploadId);
        const fabricatedId = randomUUID();

        const result = await runInvestigationForWorkspace({
          workspaceId,
          investigationId,
          question: "What payment error occurred?",
          llmClient: mockLlmClient(async () =>
            modelResponse([validId!], [foreignId!, fabricatedId])
          ),
        });

        expect(result?.ok).toBe(true);
        if (result && result.ok) {
          expect(result.run.supportingEventIds).toEqual([validId!]);
          expect(result.run.supportingEventIds).not.toContain(foreignId);
          expect(result.run.supportingEventIds).not.toContain(fabricatedId);
          expect(result.run.confidence).toBe("low");
          expect(result.run.uncertainty).toContain(
            "not present in the selected evidence"
          );
          expect(JSON.stringify(result.run)).not.toContain(foreignId!);
          expect(JSON.stringify(result.run)).not.toContain(fabricatedId);

          const persisted = await getInvestigationRunById(result.run.id);
          expect(persisted?.status).toBe("COMPLETED");
          expect(persisted?.supportingEventIds).toEqual([validId!]);
          expect(JSON.stringify(persisted)).not.toContain(fabricatedId);
        }
      }
    );
  });

  test("provider timeout, provider failure, and invalid output persist failed runs", async () => {
    const { runInvestigationForWorkspace } = await import(
      "@/lib/investigation-ai"
    );
    const { getInvestigationRunById } = await import("@/db/runs");
    const { LlmClientError } = await import("@/lib/llm-client");

    await withInvestigations(async ({ workspaceId, investigationId }) => {
      await createActiveUpload(workspaceId, investigationId, [
        event("2024-01-15T10:00:00Z", "Checkout timeout"),
      ]);

      const timeoutResult = await runInvestigationForWorkspace({
        workspaceId,
        investigationId,
        question: "What happened?",
        llmClient: mockLlmClient(async () => {
          throw new LlmClientError("LLM_TIMEOUT", "timed out");
        }),
      });
      expect(timeoutResult?.ok).toBe(false);
      if (timeoutResult && !timeoutResult.ok) {
        expect(timeoutResult.code).toBe("LLM_TIMEOUT");
        expect(timeoutResult.status).toBe(504);
        const run = await getInvestigationRunById(timeoutResult.runId);
        expect(run?.status).toBe("FAILED");
        expect(run?.errorMessage).toBe("AI provider timed out.");
        expect(run?.finishedAt).not.toBeNull();
      }

      const providerResult = await runInvestigationForWorkspace({
        workspaceId,
        investigationId,
        question: "What happened?",
        llmClient: mockLlmClient(async () => {
          throw new LlmClientError("LLM_PROVIDER_ERROR", "HTTP 500", 500);
        }),
      });
      expect(providerResult?.ok).toBe(false);
      if (providerResult && !providerResult.ok) {
        expect(providerResult.code).toBe("LLM_PROVIDER_ERROR");
        expect(providerResult.status).toBe(502);
        const run = await getInvestigationRunById(providerResult.runId);
        expect(run?.status).toBe("FAILED");
        expect(run?.errorMessage).toBe("AI provider request failed.");
      }

      const invalidResult = await runInvestigationForWorkspace({
        workspaceId,
        investigationId,
        question: "What happened?",
        llmClient: mockLlmClient(async () => "this is not JSON"),
      });
      expect(invalidResult?.ok).toBe(false);
      if (invalidResult && !invalidResult.ok) {
        expect(invalidResult.code).toBe("INVALID_MODEL_RESPONSE");
        expect(invalidResult.status).toBe(502);
        const run = await getInvestigationRunById(invalidResult.runId);
        expect(run?.status).toBe("FAILED");
        expect(run?.errorMessage).toContain("invalid structured response");
      }
    });
  });

  test("run creation is workspace-scoped and cross-workspace attempts create no run", async () => {
    const { runInvestigationForWorkspace } = await import(
      "@/lib/investigation-ai"
    );
    const { investigationRuns } = await import("@/db/schema");

    await withInvestigations(
      async ({
        workspaceId,
        otherWorkspaceId,
        investigationId,
        otherInvestigationId,
      }) => {
        await createActiveUpload(workspaceId, investigationId, [
          event("2024-01-15T10:00:00Z", "Payment failure"),
        ]);

        let calls = 0;
        const llmClient = mockLlmClient(async () => {
          calls += 1;
          return modelResponse([]);
        });

        const foreign = await runInvestigationForWorkspace({
          workspaceId: otherWorkspaceId,
          investigationId,
          question: "What happened?",
          llmClient,
        });
        expect(foreign).toBeNull();

        const foreignInvestigation = await runInvestigationForWorkspace({
          workspaceId: otherWorkspaceId,
          investigationId: otherInvestigationId,
          question: "What happened?",
          llmClient,
        });
        expect(foreignInvestigation).toBeNull();
        expect(calls).toBe(0);

        const runs = await db!
          .select({ id: investigationRuns.id })
          .from(investigationRuns)
          .where(
            and(
              sql`${investigationRuns.investigationId} in (${investigationId}, ${otherInvestigationId})`
            )
          );
        expect(runs).toEqual([]);
      }
    );
  });
});
