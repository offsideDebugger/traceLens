import "dotenv/config";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";

let activeWorkspaceId: string | null = null;

mock.module("@/lib/auth", () => ({
  authenticateRequest: async () =>
    activeWorkspaceId
      ? {
          userId: "route-test-user",
          email: "routes@example.test",
          workspaceId: activeWorkspaceId,
          sessionId: "route-test-session",
          expiresAt: new Date(Date.now() + 60_000),
        }
      : null,
  rejectCrossOriginRequest: () => null,
}));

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

const originalUploadDir = process.env.UPLOAD_DIR;
let tempUploadDir = "";
const workspaceIds: string[] = [];

beforeAll(async () => {
  tempUploadDir = await mkdtemp(path.join(tmpdir(), "tracelens-routes-"));
  process.env.UPLOAD_DIR = tempUploadDir;
});

afterEach(async () => {
  activeWorkspaceId = null;
  if (db && workspaceIds.length > 0) {
    const { investigations, workspaces } = await import("@/db/schema");
    await db
      .delete(investigations)
      .where(inArray(investigations.workspaceId, workspaceIds));
    await db.delete(workspaces).where(inArray(workspaces.id, workspaceIds));
    workspaceIds.length = 0;
  }
});

afterAll(async () => {
  const { closeIngestionQueue } = await import("@/lib/queue");
  const { closeRateLimitRedis } = await import("@/lib/rate-limit");
  await closeIngestionQueue().catch(() => undefined);
  await closeRateLimitRedis().catch(() => undefined);
  if (tempUploadDir) {
    await rm(tempUploadDir, { recursive: true, force: true });
  }
  if (originalUploadDir === undefined) {
    delete process.env.UPLOAD_DIR;
  } else {
    process.env.UPLOAD_DIR = originalUploadDir;
  }
});

async function createWorkspace(): Promise<string> {
  const { workspaces } = await import("@/db/schema");
  const workspaceId = randomUUID();
  workspaceIds.push(workspaceId);
  await db!.insert(workspaces).values({ id: workspaceId });
  return workspaceId;
}

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function createInvestigationViaRoute(name: string): Promise<string> {
  const route = await import("@/app/api/investigations/route");
  const response = await route.POST(
    new Request("http://localhost/api/investigations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    })
  );
  expect(response.status).toBe(201);
  const payload = (await response.json()) as { id: string };
  return payload.id;
}

async function createCompletedUpload(
  workspaceId: string,
  investigationId: string,
  events: Parameters<
    typeof import("@/db/uploads").insertUploadLogEvents
  >[1]
): Promise<{ uploadId: string }> {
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
    filename: "fixture.jsonl",
    storageKey: `${investigationId}-${uploadId}.jsonl`,
  });
  expect(claim.outcome).toBe("claimed");
  await markUploadProcessing(uploadId);
  if (events.length > 0) {
    await insertUploadLogEvents(uploadId, events);
  }
  await completeUploadById(uploadId, {
    totalEvents: events.length,
    malformedLines: 0,
  });
  return { uploadId };
}

describe.skipIf(!dbAvailable)("route handler behavior", () => {
  test("workspace-scoped routes return 404 for missing workspace and foreign investigations", async () => {
    const workspaceA = await createWorkspace();
    const workspaceB = await createWorkspace();
    activeWorkspaceId = workspaceA;
    const investigationId = await createInvestigationViaRoute("Scoped");

    const routes = await Promise.all([
      import("@/app/api/investigations/[id]/route"),
      import("@/app/api/investigations/[id]/status/route"),
      import("@/app/api/investigations/[id]/analysis/route"),
      import("@/app/api/investigations/[id]/events/route"),
      import("@/app/api/investigations/[id]/runs/route"),
    ]);
    const [detailRoute, statusRoute, analysisRoute, eventsRoute, runsRoute] =
      routes;

    const url = (suffix = "") =>
      `http://localhost/api/investigations/${investigationId}${suffix}`;
    const context = routeContext(investigationId);

    activeWorkspaceId = workspaceB;
    expect((await detailRoute.GET(new Request(url()), context)).status).toBe(
      404
    );
    expect((await statusRoute.GET(new Request(url("/status")), context)).status).toBe(
      404
    );
    expect(
      (await analysisRoute.GET(new Request(url("/analysis")), context)).status
    ).toBe(404);
    expect(
      (await eventsRoute.GET(new Request(url("/events")), context)).status
    ).toBe(404);
    expect((await runsRoute.GET(new Request(url("/runs")), context)).status).toBe(
      404
    );
    const foreignPatch = await detailRoute.PATCH(
      new Request(url(), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Stolen" }),
      }),
      context
    );
    expect(foreignPatch.status).toBe(404);

    activeWorkspaceId = null;
    expect((await detailRoute.GET(new Request(url()), context)).status).toBe(
      401
    );
    expect(
      (await eventsRoute.GET(new Request(url("/events")), context)).status
    ).toBe(401);
  });

  test("rename validates input and updates the investigation name", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("Original");
    const detailRoute = await import("@/app/api/investigations/[id]/route");
    const context = routeContext(investigationId);
    const url = `http://localhost/api/investigations/${investigationId}`;

    const empty = await detailRoute.PATCH(
      new Request(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "   " }),
      }),
      context
    );
    expect(empty.status).toBe(400);

    const extraField = await detailRoute.PATCH(
      new Request(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Valid", workspaceId }),
      }),
      context
    );
    expect(extraField.status).toBe(400);

    const renamed = await detailRoute.PATCH(
      new Request(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "  Renamed investigation  " }),
      }),
      context
    );
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as { name: string }).name).toBe(
      "Renamed investigation"
    );

    const fetched = await detailRoute.GET(new Request(url), context);
    expect(fetched.status).toBe(200);
    expect(((await fetched.json()) as { name: string }).name).toBe(
      "Renamed investigation"
    );
  });

  test("events route rejects unknown query params and invalid sort values", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("Events");
    const eventsRoute = await import(
      "@/app/api/investigations/[id]/events/route"
    );
    const context = routeContext(investigationId);

    const unknown = await eventsRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/events?foo=bar`
      ),
      context
    );
    expect(unknown.status).toBe(400);
    const unknownBody = (await unknown.json()) as {
      error: { code: string; message: string };
    };
    expect(unknownBody.error.code).toBe("VALIDATION_ERROR");

    const badSort = await eventsRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/events?sort=timestamp%3Bdrop`
      ),
      context
    );
    expect(badSort.status).toBe(400);

    const empty = await eventsRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/events?sort=oldest`
      ),
      context
    );
    expect(empty.status).toBe(200);
    const payload = (await empty.json()) as {
      items: unknown[];
      total: number;
      sort: string;
      activeUploadId: string | null;
    };
    expect(payload.items).toEqual([]);
    expect(payload.total).toBe(0);
    expect(payload.sort).toBe("oldest");
    expect(payload.activeUploadId).toBeNull();
  });

  test("events route applies validated filters and paginates the active upload", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("Filtered events");
    const eventsRoute = await import(
      "@/app/api/investigations/[id]/events/route"
    );
    const { uploadId } = await createCompletedUpload(
      workspaceId,
      investigationId,
      [
        {
          timestamp: new Date("2024-01-15T10:00:00.000Z"),
          level: "ERROR",
          service: "checkout",
          message: "Payment timeout",
          metadata: {},
        },
        {
          timestamp: new Date("2024-01-15T10:00:01.000Z"),
          level: "INFO",
          service: "api",
          message: "Health check",
          metadata: {},
        },
        {
          timestamp: new Date("2024-01-15T10:00:02.000Z"),
          level: "ERROR",
          service: "checkout",
          message: "Payment gateway retry",
          metadata: {},
        },
      ]
    );
    const response = await eventsRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/events?level=ERROR&search=Payment&page=1&pageSize=1&sort=oldest`
      ),
      routeContext(investigationId)
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      activeUploadId: string;
      items: Array<{ message: string }>;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      hasNextPage: boolean;
      hasPreviousPage: boolean;
      sort: string;
    };
    expect(payload.activeUploadId).toBe(uploadId);
    expect(payload.items.map((item) => item.message)).toEqual([
      "Payment timeout",
    ]);
    expect(payload.page).toBe(1);
    expect(payload.pageSize).toBe(1);
    expect(payload.total).toBe(2);
    expect(payload.totalPages).toBe(2);
    expect(payload.hasNextPage).toBe(true);
    expect(payload.hasPreviousPage).toBe(false);
    expect(payload.sort).toBe("oldest");
  });

  test("upload route accepts a JSONL file, worker processing completes it, and status/analysis/events reflect the result", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("Upload flow");
    const uploadRoute = await import(
      "@/app/api/investigations/[id]/upload/route"
    );
    const statusRoute = await import(
      "@/app/api/investigations/[id]/status/route"
    );
    const analysisRoute = await import(
      "@/app/api/investigations/[id]/analysis/route"
    );
    const eventsRoute = await import(
      "@/app/api/investigations/[id]/events/route"
    );
    const context = routeContext(investigationId);

    const lines = [
      JSON.stringify({
        timestamp: "2024-01-15T10:00:00.000Z",
        level: "INFO",
        service: "api",
        message: "request started",
      }),
      JSON.stringify({
        timestamp: "2024-01-15T10:00:05.000Z",
        level: "ERROR",
        service: "checkout",
        message: "Payment timeout for order 42",
      }),
      "{broken json",
    ];
    const formData = new FormData();
    formData.append(
      "file",
      new File([lines.join("\n")], "logs.jsonl", {
        type: "application/x-ndjson",
      })
    );

    const uploadResponse = await uploadRoute.POST(
      new Request(
        `http://localhost/api/investigations/${investigationId}/upload`,
        { method: "POST", body: formData }
      ),
      context
    );
    expect(uploadResponse.status).toBe(202);
    const uploadPayload = (await uploadResponse.json()) as {
      jobId: string;
      investigation: { status: string; latestUpload: { id: string } | null };
    };
    expect(uploadPayload.investigation.status).toBe("PROCESSING");
    expect(uploadPayload.jobId).toMatch(/^ingest-/);
    const uploadId = uploadPayload.jobId.slice("ingest-".length);
    const storageKey = `${investigationId}-${uploadId}.jsonl`;

    // Remove the queued job so this test performs the worker step in-process.
    const { getIngestionQueue } = await import("@/lib/queue");
    const queuedJob = await getIngestionQueue().getJob(uploadPayload.jobId);
    await queuedJob?.remove().catch(() => undefined);

    const uploads = await import("@/db/uploads");
    const row = await uploads.getUploadById(uploadId);
    expect(row?.storageKey).toBe(storageKey);

    const { processIngestionJob } = await import("@/lib/ingestion");
    const { resolveUploadPath, deleteUploadedFile } = await import(
      "@/lib/storage"
    );
    const filePath = resolveUploadPath(storageKey);
    // A successful API response leaves ownership of the file with this
    // pending generation; it must remain available for the worker to read.
    await access(filePath);

    const latestRow = await uploads.getUploadById(uploadId);
    if (latestRow?.status === "PENDING") {
      // No worker touched the job: perform the worker step in-process.
      await processIngestionJob(
        { uploadId, storageKey },
        undefined,
        { filePath }
      );
      // The worker removes the file only after terminal state is persisted.
      // Processing itself must be able to consume the accepted upload.
      await access(filePath);
      await deleteUploadedFile(latestRow.storageKey!);
    } else {
      // A developer's background worker picked up the job; wait for it.
      const waitDeadline = Date.now() + 15_000;
      while (Date.now() < waitDeadline) {
        const current = await uploads.getUploadById(uploadId);
        if (current?.status === "COMPLETED" || current?.status === "FAILED") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    const statusResponse = await statusRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/status`
      ),
      context
    );
    expect(statusResponse.status).toBe(200);
    const status = (await statusResponse.json()) as {
      status: string;
      totalEvents: number;
      malformedLines: number;
      errorMessage?: string | null;
      latestUpload?: { status: string; errorMessage?: string | null } | null;
    };
    expect(status.status, JSON.stringify(status)).toBe("COMPLETED");
    expect(status.totalEvents).toBe(2);
    expect(status.malformedLines).toBe(1);

    const eventsResponse = await eventsRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/events?sort=severity`
      ),
      context
    );
    expect(eventsResponse.status).toBe(200);
    const eventsPayload = (await eventsResponse.json()) as {
      total: number;
      items: Array<{ level: string }>;
    };
    expect(eventsPayload.total).toBe(2);
    expect(eventsPayload.items[0]?.level).toBe("ERROR");

    const analysisResponse = await analysisRoute.GET(
      new Request(
        `http://localhost/api/investigations/${investigationId}/analysis`
      ),
      context
    );
    expect(analysisResponse.status).toBe(200);
    const analysis = (await analysisResponse.json()) as {
      totalEvents: number;
      errorEvents: number;
      errorGroups: unknown[];
    };
    expect(analysis.totalEvents).toBe(2);
    expect(analysis.errorEvents).toBe(1);
    expect(analysis.errorGroups).toHaveLength(1);
  });

  test("upload route rejects unsupported extensions before storing a file", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("Bad extension");
    const uploadRoute = await import(
      "@/app/api/investigations/[id]/upload/route"
    );
    const formData = new FormData();
    formData.append(
      "file",
      new File(["hello"], "notes.txt", { type: "text/plain" })
    );

    const response = await uploadRoute.POST(
      new Request(
        `http://localhost/api/investigations/${investigationId}/upload`,
        { method: "POST", body: formData }
      ),
      routeContext(investigationId)
    );
    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error: { code: string } };
    expect(payload.error.code).toBe("INVALID_FILE_TYPE");
  });

  test("AI run route persists results with a mocked provider, exposes history, and fails safely without evidence", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("AI route");
    const { logEvents } = await import("@/db/schema");

    const { uploadId } = await createCompletedUpload(
      workspaceId,
      investigationId,
      [
        {
          timestamp: new Date("2024-01-15T10:00:00.000Z"),
          level: "ERROR",
          service: "checkout",
          message: "Payment gateway timeout for order 9001",
          metadata: { orderId: 9001 },
        },
        {
          timestamp: new Date("2024-01-15T10:00:05.000Z"),
          level: "INFO",
          service: "checkout",
          message: "Retry scheduled",
          metadata: {},
        },
      ]
    );
    const insertedEvents = await db!
      .select({ id: logEvents.id })
      .from(logEvents)
      .where(eq(logEvents.uploadId, uploadId));
    const eventId = insertedEvents[0]!.id;

    const runsRoute = await import("@/app/api/investigations/[id]/runs/route");
    const context = routeContext(investigationId);

    const originalFetch = globalThis.fetch;
    const originalEnv = {
      LLM_API_KEY: process.env.LLM_API_KEY,
      LLM_BASE_URL: process.env.LLM_BASE_URL,
      LLM_MODEL: process.env.LLM_MODEL,
      LLM_TIMEOUT_MS: process.env.LLM_TIMEOUT_MS,
    };
    process.env.LLM_API_KEY = "test-key";
    process.env.LLM_BASE_URL = "http://llm.test/v1";
    process.env.LLM_MODEL = "test-model";
    process.env.LLM_TIMEOUT_MS = "5000";

    const modelResponse = {
      summary: "Repeated payment timeouts were the main error.",
      findings: [
        {
          statement: "Payment gateway timeouts appear in the selected evidence.",
          supportingEventIds: [eventId],
        },
      ],
      supportingEventIds: [eventId],
      possibleExplanations: [
        {
          title: "Payment provider delay",
          description: "Timeouts may indicate provider slowness.",
          confidence: "medium",
          supportingEventIds: [eventId],
        },
      ],
      confidence: "medium",
      uncertainty: "Only a bounded evidence sample was analyzed.",
      missingInformation: ["Provider latency metrics"],
      recommendedNextSteps: ["Check provider status"],
    };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("http://llm.test/")) {
        return Response.json({
          choices: [
            { message: { content: JSON.stringify(modelResponse) } },
          ],
        });
      }
      return originalFetch(input as RequestInfo);
    }) as typeof fetch;

    try {
      const created = await runsRoute.POST(
        new Request(
          `http://localhost/api/investigations/${investigationId}/runs`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              question: "Why did checkout errors spike?",
            }),
          }
        ),
        context
      );
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as {
        run: { status: string; summary: string; id: string };
        evidence: Array<{ id: string }>;
      };
      expect(createdBody.run.status).toBe("COMPLETED");
      expect(createdBody.run.summary).toBe(modelResponse.summary);
      expect(createdBody.evidence.length).toBeGreaterThanOrEqual(1);

      const history = await runsRoute.GET(
        new Request(
          `http://localhost/api/investigations/${investigationId}/runs`
        ),
        context
      );
      expect(history.status).toBe(200);
      const historyBody = (await history.json()) as {
        runs: Array<{ id: string; question: string; status: string }>;
      };
      expect(historyBody.runs).toHaveLength(1);
      expect(historyBody.runs[0]?.id).toBe(createdBody.run.id);
      expect(historyBody.runs[0]?.question).toBe(
        "Why did checkout errors spike?"
      );

      const invalid = await runsRoute.POST(
        new Request(
          `http://localhost/api/investigations/${investigationId}/runs`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ question: "no" }),
          }
        ),
        context
      );
      expect(invalid.status).toBe(400);

      // Empty investigation produces a persisted FAILED run without calling the LLM.
      const emptyId = await createInvestigationViaRoute("AI empty");
      const emptyResponse = await runsRoute.POST(
        new Request(`http://localhost/api/investigations/${emptyId}/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: "What happened here?" }),
        }),
        routeContext(emptyId)
      );
      expect(emptyResponse.status).toBe(422);
      const emptyBody = (await emptyResponse.json()) as {
        error: { code: string; details?: { runId?: string } };
      };
      expect(emptyBody.error.code).toBe("NO_EVIDENCE");
      expect(emptyBody.error.details?.runId).toBeTruthy();

      const emptyHistory = await runsRoute.GET(
        new Request(`http://localhost/api/investigations/${emptyId}/runs`),
        routeContext(emptyId)
      );
      const emptyHistoryBody = (await emptyHistory.json()) as {
        runs: Array<{ status: string; errorMessage: string | null }>;
      };
      expect(emptyHistoryBody.runs).toHaveLength(1);
      expect(emptyHistoryBody.runs[0]?.status).toBe("FAILED");
      expect(emptyHistoryBody.runs[0]?.errorMessage).toBeTruthy();
    } finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  test("AI run route enforces the per-workspace rate limit with 429 and Retry-After", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("AI rate limit");
    const runsRoute = await import("@/app/api/investigations/[id]/runs/route");
    const { getRateLimitKey, getRateLimitRedis } = await import(
      "@/lib/rate-limit"
    );
    const context = routeContext(investigationId);
    const previousMax = process.env.RATE_LIMIT_AI_MAX;
    process.env.RATE_LIMIT_AI_MAX = "1";
    try {
      const makeRequest = () =>
        runsRoute.POST(
          new Request(
            `http://localhost/api/investigations/${investigationId}/runs`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ question: "Why did this fail?" }),
            }
          ),
          context
        );

      // No evidence: persisted FAILED run, still counts against the limit.
      const first = await makeRequest();
      expect(first.status).toBe(422);

      const second = await makeRequest();
      expect(second.status).toBe(429);
      expect(second.headers.get("Retry-After")).toBeTruthy();
      const body = (await second.json()) as {
        error: { code: string; details: { limit: number } };
      };
      expect(body.error.code).toBe("RATE_LIMITED");
      expect(body.error.details.limit).toBe(1);
    } finally {
      if (previousMax === undefined) {
        delete process.env.RATE_LIMIT_AI_MAX;
      } else {
        process.env.RATE_LIMIT_AI_MAX = previousMax;
      }
      await getRateLimitRedis()
        .del(getRateLimitKey("ai_run", workspaceId))
        .catch(() => undefined);
    }
  });

  test("deleting an investigation via route removes it and subsequent requests are 404", async () => {
    const workspaceId = await createWorkspace();
    activeWorkspaceId = workspaceId;
    const investigationId = await createInvestigationViaRoute("Delete route");
    const detailRoute = await import("@/app/api/investigations/[id]/route");
    const context = routeContext(investigationId);

    const deleted = await detailRoute.DELETE(
      new Request(`http://localhost/api/investigations/${investigationId}`, {
        method: "DELETE",
      }),
      context
    );
    expect(deleted.status).toBe(204);

    const after = await detailRoute.GET(
      new Request(`http://localhost/api/investigations/${investigationId}`),
      context
    );
    expect(after.status).toBe(404);
  });
});
