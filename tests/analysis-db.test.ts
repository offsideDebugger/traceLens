import "dotenv/config";

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ParsedLogEvent } from "@/lib/log-parser";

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

async function withInvestigation(
  run: (ctx: {
    workspaceId: string;
    otherWorkspaceId: string;
    investigationId: string;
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
    "Analysis DB test"
  );

  try {
    await run({
      workspaceId,
      otherWorkspaceId,
      investigationId: investigation.id,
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
    filename: "analysis.jsonl",
    storageKey: `analysis-${uploadId}.jsonl`,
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

describe.skipIf(!dbAvailable)("log analysis database queries", () => {
  test("empty investigation returns an empty analysis", async () => {
    const { getInvestigationAnalysisForWorkspace } = await import(
      "@/db/analysis"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const analysis = await getInvestigationAnalysisForWorkspace(
        workspaceId,
        investigationId
      );

      expect(analysis).not.toBeNull();
      expect(analysis?.investigationId).toBe(investigationId);
      expect(analysis?.activeUploadId).toBeNull();
      expect(analysis?.totalEvents).toBe(0);
      expect(analysis?.errorEvents).toBe(0);
      expect(analysis?.firstEventAt).toBeNull();
      expect(analysis?.lastEventAt).toBeNull();
      expect(analysis?.errorGroups).toEqual([]);
      expect(analysis?.timeDistribution.buckets).toEqual([]);
      expect(analysis?.spikes).toEqual([]);
      expect(analysis?.timeline).toEqual([]);
    });
  });

  test("groups equivalent errors, separates distinct errors, and keeps severity", async () => {
    const { getInvestigationAnalysisForWorkspace } = await import(
      "@/db/analysis"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      await createActiveUpload(workspaceId, investigationId, [
        event("2024-01-15T10:00:00Z", "Payment failed for order 12345"),
        event("2024-01-15T10:01:00Z", "Payment failed for order 98765"),
        event(
          "2024-01-15T10:02:00Z",
          "Payment failed for order 55555",
          "FATAL"
        ),
        event("2024-01-15T10:03:00Z", "Database connection timed out"),
        event(
          "2024-01-15T10:04:00Z",
          "Payment failed for order 11111",
          "WARN"
        ),
        event(
          "2024-01-15T10:05:00Z",
          "Payment failed for order 22222",
          "INFO"
        ),
      ]);

      const analysis = await getInvestigationAnalysisForWorkspace(
        workspaceId,
        investigationId
      );

      expect(analysis?.totalEvents).toBe(6);
      expect(analysis?.errorEvents).toBe(4);
      expect(analysis?.errorGroups).toHaveLength(3);

      const paymentGroup = analysis?.errorGroups.find(
        (group) =>
          group.level === "ERROR" &&
          group.message.startsWith("Payment failed")
      );
      expect(paymentGroup?.count).toBe(2);
      expect(paymentGroup?.firstSeen).toBe("2024-01-15T10:00:00.000Z");
      expect(paymentGroup?.lastSeen).toBe("2024-01-15T10:01:00.000Z");
      expect(paymentGroup?.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      const fatalGroup = analysis?.errorGroups.find(
        (group) =>
          group.level === "FATAL" &&
          group.message.startsWith("Payment failed")
      );
      expect(fatalGroup?.count).toBe(1);
      expect(fatalGroup?.fingerprint).not.toBe(paymentGroup?.fingerprint);

      const timeoutGroup = analysis?.errorGroups.find((group) =>
        group.message.includes("Database connection timed out")
      );
      expect(timeoutGroup?.count).toBe(1);
      expect(timeoutGroup?.fingerprint).not.toBe(paymentGroup?.fingerprint);
    });
  });

  test("counts high-volume recurring errors and buckets every event", async () => {
    const { getInvestigationAnalysisForWorkspace } = await import(
      "@/db/analysis"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const base = Date.parse("2024-01-15T10:00:00.000Z");
      const total = 1000;
      const events = Array.from({ length: total }, (_, index) =>
        event(
          new Date(base + index * 500),
          `Order processing failed for order ${100000 + index}`
        )
      );
      await createActiveUpload(workspaceId, investigationId, events);

      const analysis = await getInvestigationAnalysisForWorkspace(
        workspaceId,
        investigationId
      );

      expect(analysis?.totalEvents).toBe(total);
      expect(analysis?.errorEvents).toBe(total);
      expect(analysis?.errorGroups).toHaveLength(1);
      expect(analysis?.errorGroups[0]?.count).toBe(total);
      expect(analysis?.errorGroups[0]?.firstSeen).toBe(
        "2024-01-15T10:00:00.000Z"
      );
      expect(analysis?.errorGroups[0]?.lastSeen).toBe(
        new Date(base + (total - 1) * 500).toISOString()
      );

      const buckets = analysis?.timeDistribution.buckets ?? [];
      expect(buckets.length).toBeGreaterThan(0);
      expect(
        buckets.reduce((sum, bucket) => sum + bucket.totalEvents, 0)
      ).toBe(total);
      expect(
        buckets.reduce((sum, bucket) => sum + bucket.errorEvents, 0)
      ).toBe(total);
    });
  });

  test("time distribution and spikes identify an abnormal burst without flagging normal buckets", async () => {
    const { getInvestigationAnalysisForWorkspace } = await import(
      "@/db/analysis"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const events: ParsedLogEvent[] = [];
      for (let minute = 0; minute < 6; minute += 1) {
        events.push(
          event(
            new Date(
              Date.UTC(2024, 0, 15, 10, minute, 10)
            ).toISOString(),
            "health check ok",
            "INFO"
          )
        );
      }
      for (let index = 0; index < 10; index += 1) {
        events.push(
          event(
            new Date(
              Date.UTC(2024, 0, 15, 10, 6, 10 + index)
            ).toISOString(),
            `Burst failure sequence ${index + 1}`
          )
        );
      }
      events.push(
        event(
          new Date(Date.UTC(2024, 0, 15, 10, 6, 30)).toISOString(),
          "health check delayed",
          "INFO"
        )
      );
      await createActiveUpload(workspaceId, investigationId, events);

      const analysis = await getInvestigationAnalysisForWorkspace(
        workspaceId,
        investigationId
      );

      expect(analysis?.totalEvents).toBe(17);
      expect(analysis?.errorEvents).toBe(10);
      expect(analysis?.bucketSeconds).toBe(60);
      expect(analysis?.timeDistribution.buckets).toHaveLength(7);
      expect(
        analysis?.timeDistribution.buckets.map((bucket) => bucket.totalEvents)
      ).toEqual([1, 1, 1, 1, 1, 1, 11]);

      const errorSpike = analysis?.spikes.find(
        (spike) => spike.kind === "error_spike"
      );
      const volumeSpike = analysis?.spikes.find(
        (spike) => spike.kind === "volume_spike"
      );
      expect(errorSpike?.bucketStart).toBe("2024-01-15T10:06:00.000Z");
      expect(errorSpike?.count).toBe(10);
      expect(volumeSpike?.bucketStart).toBe("2024-01-15T10:06:00.000Z");
      expect(volumeSpike?.count).toBe(11);
      expect(
        analysis?.spikes.every(
          (spike) => spike.bucketStart === "2024-01-15T10:06:00.000Z"
        )
      ).toBe(true);

      const timeline = analysis?.timeline ?? [];
      expect(
        timeline.some(
          (item) =>
            item.kind === "error_spike" &&
            item.timestamp === "2024-01-15T10:06:00.000Z"
        )
      ).toBe(true);
      expect(
        timeline.some((item) => item.kind === "volume_spike")
      ).toBe(true);
      expect(
        timeline.some(
          (item) =>
            item.kind === "recurring_error" && item.count === 10
        )
      ).toBe(true);
    });
  });

  test("analysis is workspace-scoped, investigation-scoped, and active-upload-only", async () => {
    const { getInvestigationAnalysisForWorkspace } = await import(
      "@/db/analysis"
    );
    const { createInvestigation } = await import("@/db/investigations");
    const {
      claimInvestigationUpload,
      markUploadProcessing,
      insertUploadLogEvents,
    } = await import("@/db/uploads");

    await withInvestigation(
      async ({ workspaceId, otherWorkspaceId, investigationId }) => {
        await createActiveUpload(workspaceId, investigationId, [
          event("2024-01-15T10:00:00Z", "Active investigation failure 42"),
        ]);

        const otherInvestigation = await createInvestigation(
          otherWorkspaceId,
          "Other workspace investigation"
        );
        await createActiveUpload(
          otherWorkspaceId,
          otherInvestigation.id,
          [
            event("2024-01-15T10:00:00Z", "Other workspace failure 99"),
            event("2024-01-15T10:01:00Z", "Other workspace failure 98"),
          ]
        );

        const hiddenUpload = randomUUID();
        const claim = await claimInvestigationUpload({
          workspaceId,
          investigationId,
          uploadId: hiddenUpload,
          filename: "staged.jsonl",
          storageKey: `staged-${hiddenUpload}.jsonl`,
        });
        expect(claim.outcome).toBe("claimed");
        await markUploadProcessing(hiddenUpload);
        await insertUploadLogEvents(hiddenUpload, [
          event("2024-01-15T10:02:00Z", "Staged failure should stay hidden"),
          event("2024-01-15T10:03:00Z", "Staged failure should stay hidden"),
        ]);

        const ownerAnalysis = await getInvestigationAnalysisForWorkspace(
          workspaceId,
          investigationId
        );
        expect(ownerAnalysis?.totalEvents).toBe(1);
        expect(ownerAnalysis?.errorGroups).toHaveLength(1);
        expect(ownerAnalysis?.errorGroups[0]?.count).toBe(1);
        expect(ownerAnalysis?.errorGroups[0]?.message).toBe(
          "Active investigation failure 42"
        );

        const otherAnalysis = await getInvestigationAnalysisForWorkspace(
          otherWorkspaceId,
          otherInvestigation.id
        );
        expect(otherAnalysis?.totalEvents).toBe(2);
        expect(otherAnalysis?.errorGroups[0]?.message).toBe(
          "Other workspace failure 99"
        );

        const crossWorkspace = await getInvestigationAnalysisForWorkspace(
          otherWorkspaceId,
          investigationId
        );
        expect(crossWorkspace).toBeNull();

        const crossInvestigation = await getInvestigationAnalysisForWorkspace(
          workspaceId,
          otherInvestigation.id
        );
        expect(crossInvestigation).toBeNull();
      }
    );
  });
});
