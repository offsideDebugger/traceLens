import "dotenv/config";

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { LogEventQuery } from "@/lib/log-events";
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
  timestamp: string,
  message: string,
  options: {
    level?: ParsedLogEvent["level"];
    service?: string | null;
    metadata?: Record<string, unknown>;
  } = {}
): ParsedLogEvent {
  return {
    timestamp: new Date(timestamp),
    level: options.level ?? "INFO",
    service: options.service === undefined ? "api" : options.service,
    message,
    metadata: options.metadata ?? {},
  };
}

function query(overrides: Partial<LogEventQuery> = {}): LogEventQuery {
  return {
    page: 1,
    pageSize: 10,
    sort: "newest",
    levels: [],
    search: null,
    from: null,
    to: null,
    ...overrides,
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
    "Log events DB test"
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
    filename: "events.jsonl",
    storageKey: `events-${uploadId}.jsonl`,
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

describe.skipIf(!dbAvailable)("log events database queries", () => {
  test("returns an empty page when there is no active upload", async () => {
    const { getInvestigationLogEventsForWorkspace } = await import(
      "@/db/log-events"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const page = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query()
      );

      expect(page).not.toBeNull();
      expect(page?.investigationId).toBe(investigationId);
      expect(page?.activeUploadId).toBeNull();
      expect(page?.items).toEqual([]);
      expect(page?.total).toBe(0);
      expect(page?.totalPages).toBe(0);
      expect(page?.hasNextPage).toBe(false);
      expect(page?.hasPreviousPage).toBe(false);
    });
  });

  test("paginates newest-first with deterministic page metadata", async () => {
    const { getInvestigationLogEventsForWorkspace } = await import(
      "@/db/log-events"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      const base = Date.parse("2024-01-15T10:00:00.000Z");
      const events = Array.from({ length: 30 }, (_, index) =>
        event(
          new Date(base + index * 1000).toISOString(),
          `Order event ${index}`,
          { service: "orders" }
        )
      );
      await createActiveUpload(workspaceId, investigationId, events);

      const first = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ page: 1, pageSize: 10 })
      );
      expect(first?.total).toBe(30);
      expect(first?.totalPages).toBe(3);
      expect(first?.page).toBe(1);
      expect(first?.pageSize).toBe(10);
      expect(first?.hasPreviousPage).toBe(false);
      expect(first?.hasNextPage).toBe(true);
      expect(first?.items).toHaveLength(10);
      expect(first?.items[0]?.message).toBe("Order event 29");
      expect(first?.items[9]?.message).toBe("Order event 20");
      expect(first?.items[0]?.timestamp).toBe(
        new Date(base + 29 * 1000).toISOString()
      );
      expect(first?.items[0]?.fingerprint).toBeNull();

      const second = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ page: 2, pageSize: 10 })
      );
      expect(second?.hasPreviousPage).toBe(true);
      expect(second?.hasNextPage).toBe(true);
      expect(second?.items[0]?.message).toBe("Order event 19");
      expect(second?.items[9]?.message).toBe("Order event 10");

      const last = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ page: 3, pageSize: 10 })
      );
      expect(last?.hasPreviousPage).toBe(true);
      expect(last?.hasNextPage).toBe(false);
      expect(last?.items).toHaveLength(10);
      expect(last?.items[0]?.message).toBe("Order event 9");
      expect(last?.items[9]?.message).toBe("Order event 0");

      const beyond = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ page: 4, pageSize: 10 })
      );
      expect(beyond?.items).toEqual([]);
      expect(beyond?.total).toBe(30);
      expect(beyond?.hasNextPage).toBe(false);

      const allIds = [
        ...(first?.items ?? []),
        ...(second?.items ?? []),
        ...(last?.items ?? []),
      ].map((item) => item.id);
      expect(new Set(allIds).size).toBe(30);
    });
  });

  test("filters by severity, message/service search, and inclusive time range", async () => {
    const { getInvestigationLogEventsForWorkspace } = await import(
      "@/db/log-events"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      await createActiveUpload(workspaceId, investigationId, [
        event("2024-01-15T10:00:00.000Z", "Health check ok", {
          service: "api",
        }),
        event("2024-01-15T10:05:00.000Z", "Payment failed for order 100% off", {
          level: "ERROR",
          service: "checkout",
          metadata: { orderId: 42, retry: false },
        }),
        event("2024-01-15T10:10:00.000Z", "Payment gateway crashed", {
          level: "FATAL",
          service: "payments",
        }),
        event("2024-01-15T10:15:00.000Z", "Payment retry scheduled", {
          level: "WARN",
          service: "checkout",
        }),
        event("2024-01-15T10:20:00.000Z", "Cache miss", {
          level: "ERROR",
          service: "api",
        }),
      ]);

      const errorsAndFatals = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ levels: ["ERROR", "FATAL"] })
      );
      expect(errorsAndFatals?.total).toBe(3);
      expect(errorsAndFatals?.items.map((item) => item.level)).toEqual([
        "ERROR",
        "FATAL",
        "ERROR",
      ]);
      expect(errorsAndFatals?.items[0]?.message).toBe("Cache miss");

      const paymentSearch = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ search: "payment" })
      );
      expect(paymentSearch?.total).toBe(3);
      expect(
        paymentSearch?.items.every((item) => item.message.startsWith("Payment"))
      ).toBe(true);

      const serviceSearch = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ search: "checkout" })
      );
      expect(serviceSearch?.total).toBe(2);

      const literalPercentSearch = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ search: "100%" })
      );
      expect(literalPercentSearch?.total).toBe(1);
      expect(literalPercentSearch?.items[0]?.message).toContain("100%");

      const timeRange = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({
          from: new Date("2024-01-15T10:05:00.000Z"),
          to: new Date("2024-01-15T10:15:00.000Z"),
        })
      );
      expect(timeRange?.total).toBe(3);
      expect(timeRange?.items.map((item) => item.message)).toEqual([
        "Payment retry scheduled",
        "Payment gateway crashed",
        "Payment failed for order 100% off",
      ]);

      const combined = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({
          levels: ["ERROR"],
          search: "payment",
          from: new Date("2024-01-15T10:05:00.000Z"),
          to: new Date("2024-01-15T10:06:00.000Z"),
        })
      );
      expect(combined?.total).toBe(1);
      expect(combined?.items[0]?.service).toBe("checkout");
      expect(combined?.items[0]?.metadata).toEqual({
        orderId: 42,
        retry: false,
      });
      expect(combined?.items[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      const noMatches = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ search: "does-not-exist" })
      );
      expect(noMatches?.items).toEqual([]);
      expect(noMatches?.total).toBe(0);
      expect(noMatches?.totalPages).toBe(0);
      expect(noMatches?.hasNextPage).toBe(false);
    });
  });

  test("supports oldest and severity sorts with deterministic tie-breaking", async () => {
    const { getInvestigationLogEventsForWorkspace } = await import(
      "@/db/log-events"
    );

    await withInvestigation(async ({ workspaceId, investigationId }) => {
      await createActiveUpload(workspaceId, investigationId, [
        event("2024-01-15T10:00:00.000Z", "Info one", { level: "INFO" }),
        event("2024-01-15T10:05:00.000Z", "Fatal one", { level: "FATAL" }),
        event("2024-01-15T10:10:00.000Z", "Warn one", { level: "WARN" }),
        event("2024-01-15T10:05:00.000Z", "Error one", { level: "ERROR" }),
      ]);

      const oldest = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ sort: "oldest" })
      );
      expect(oldest?.sort).toBe("oldest");
      const oldestItems = oldest?.items ?? [];
      expect(oldestItems[0]?.message).toBe("Info one");
      expect(oldestItems[3]?.message).toBe("Warn one");
      expect([oldestItems[1]?.message, oldestItems[2]?.message].sort()).toEqual(
        ["Error one", "Fatal one"]
      );
      const oldestTimestamps = oldestItems.map((item) =>
        Date.parse(item.timestamp)
      );
      expect(oldestTimestamps).toEqual([...oldestTimestamps].sort((a, b) => a - b));
      if (oldestItems[1]?.timestamp === oldestItems[2]?.timestamp) {
        expect(oldestItems[1]!.id < oldestItems[2]!.id).toBe(true);
      }

      const severity = await getInvestigationLogEventsForWorkspace(
        workspaceId,
        investigationId,
        query({ sort: "severity" })
      );
      expect(severity?.sort).toBe("severity");
      expect(severity?.items.map((item) => item.message)).toEqual([
        "Fatal one",
        "Error one",
        "Warn one",
        "Info one",
      ]);
    });
  });

  test("reads only the active upload and enforces workspace/investigation isolation", async () => {
    const { getInvestigationLogEventsForWorkspace } = await import(
      "@/db/log-events"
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
          event("2024-01-15T10:00:00.000Z", "Active event one"),
          event("2024-01-15T10:01:00.000Z", "Active event two"),
        ]);

        const stagedUploadId = randomUUID();
        const claim = await claimInvestigationUpload({
          workspaceId,
          investigationId,
          uploadId: stagedUploadId,
          filename: "staged.jsonl",
          storageKey: `staged-${stagedUploadId}.jsonl`,
        });
        expect(claim.outcome).toBe("claimed");
        await markUploadProcessing(stagedUploadId);
        await insertUploadLogEvents(stagedUploadId, [
          event("2024-01-15T10:02:00.000Z", "Staged event hidden"),
        ]);

        const otherInvestigation = await createInvestigation(
          otherWorkspaceId,
          "Other workspace investigation"
        );
        await createActiveUpload(otherWorkspaceId, otherInvestigation.id, [
          event("2024-01-15T10:00:00.000Z", "Other workspace event"),
        ]);

        const ownerPage = await getInvestigationLogEventsForWorkspace(
          workspaceId,
          investigationId,
          query()
        );
        expect(ownerPage?.total).toBe(2);
        expect(ownerPage?.items.map((item) => item.message)).toEqual([
          "Active event two",
          "Active event one",
        ]);

        const otherPage = await getInvestigationLogEventsForWorkspace(
          otherWorkspaceId,
          otherInvestigation.id,
          query()
        );
        expect(otherPage?.total).toBe(1);
        expect(otherPage?.items[0]?.message).toBe("Other workspace event");

        const crossWorkspace = await getInvestigationLogEventsForWorkspace(
          otherWorkspaceId,
          investigationId,
          query()
        );
        expect(crossWorkspace).toBeNull();

        const crossInvestigation = await getInvestigationLogEventsForWorkspace(
          workspaceId,
          otherInvestigation.id,
          query()
        );
        expect(crossInvestigation).toBeNull();

        const unknownInvestigation = await getInvestigationLogEventsForWorkspace(
          workspaceId,
          randomUUID(),
          query()
        );
        expect(unknownInvestigation).toBeNull();
      }
    );
  });
});
