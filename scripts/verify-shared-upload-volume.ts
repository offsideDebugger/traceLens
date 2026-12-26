/**
 * End-to-end verification of the API -> shared upload volume -> worker -> DB
 * lifecycle. Run this against a locally running app (`bun run dev` + `bun run
 * worker`) or the Docker Compose stack (`docker compose up -d`) to prove that a
 * file written by the API process is read and processed by the worker process.
 *
 * Usage:
 *   bun scripts/verify-shared-upload-volume.ts
 *
 * Optional environment variables:
 *   APP_URL=http://localhost:3000
 *   VERIFY_COMPOSE_SERVICE=worker   # verifies temp-file cleanup inside the
 *                                   # container via `docker compose exec`
 *   VERIFY_HOST_UPLOAD_DIR=.uploads # verifies temp-file cleanup on the host
 *                                   # (useful for local API+worker runs)
 */
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";

const APP_URL = (process.env.APP_URL ?? "http://localhost:3000").replace(
  /\/$/,
  ""
);
const APP_ORIGIN = new URL(APP_URL).origin;
let verificationCookie: string | null = null;
let verificationInvestigationId: string | null = null;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function registerVerificationAccount(): Promise<string> {
  const response = await fetch(`${APP_URL}/api/auth/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: APP_ORIGIN,
    },
    body: JSON.stringify({
      email: `shared-volume-${randomUUID()}@example.test`,
      password: `verification-${randomUUID()}`,
    }),
  });
  assert(response.status === 201, `Account registration returned ${response.status}`);

  const setCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""];
  const cookieHeader = setCookies.find((value) =>
    value.includes("tracelens_session=")
  );
  assert(cookieHeader, "API did not set the session cookie");

  const sessionCookie = cookieHeader.split(";")[0]?.trim();
  assert(sessionCookie, "Could not parse the session cookie");
  return sessionCookie;
}

async function apiJson<T>(
  cookie: string,
  route: string,
  init: RequestInit = {}
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${APP_URL}${route}`, {
    ...init,
    cache: "no-store",
    headers: {
      ...(init.headers ?? {}),
      Cookie: cookie,
      Origin: APP_ORIGIN,
    },
  });
  const body = (await response.json().catch(() => null)) as T;
  return { status: response.status, body };
}

function checkCleanedUp(storageKey: string): void {
  const composeService = process.env.VERIFY_COMPOSE_SERVICE?.trim();
  if (composeService) {
    const result = spawnSync(
      "docker",
      [
        "compose",
        "exec",
        "-T",
        composeService,
        "sh",
        "-c",
        `test ! -e /app/.uploads/${storageKey}`,
      ],
      { encoding: "utf8" }
    );
    assert(
      result.status === 0,
      `Temp file still exists in ${composeService} container: ${storageKey}`
    );
    console.log(
      `[verify] Confirmed ${storageKey} was removed from ${composeService} container's /app/.uploads`
    );
    return;
  }

  const hostDir = process.env.VERIFY_HOST_UPLOAD_DIR?.trim();
  if (hostDir) {
    const filePath = path.resolve(hostDir, storageKey);
    assert(
      !existsSync(filePath),
      `Temp file still exists on host: ${filePath}`
    );
    console.log(`[verify] Confirmed ${storageKey} was removed from ${hostDir}`);
    return;
  }

  console.log(
    "[verify] Temp cleanup check skipped (set VERIFY_COMPOSE_SERVICE or VERIFY_HOST_UPLOAD_DIR to verify)"
  );
}

async function main(): Promise<void> {
  console.log(`[verify] Target API: ${APP_URL}`);

  const cookie = await registerVerificationAccount();
  verificationCookie = cookie;

  const created = await apiJson<{ id: string; name: string }>(
    cookie,
    "/api/investigations",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `shared-volume-verify-${new Date().toISOString()}`,
      }),
    }
  );
  assert(
    created.status === 201 && created.body?.id,
    `POST /api/investigations returned ${created.status}`
  );
  const investigationId = created.body.id;
  verificationInvestigationId = investigationId;
  console.log(`[verify] Created investigation ${investigationId}`);

  const marker = `verify-marker-${Date.now()}`;
  const lines = [
    JSON.stringify({
      timestamp: "2024-01-15T10:00:00.000Z",
      level: "INFO",
      service: "api",
      message: `startup ${marker}`,
      metadata: { marker },
    }),
    JSON.stringify({
      timestamp: "2024-01-15T10:00:01.000Z",
      level: "ERROR",
      service: "checkout",
      message: `payment timeout ${marker}`,
      metadata: { marker },
    }),
    JSON.stringify({
      timestamp: "2024-01-15T10:00:02.000Z",
      level: "INFO",
      service: "api",
      message: `shutdown ${marker}`,
      metadata: { marker },
    }),
    "{not valid json",
  ];
  const formData = new FormData();
  formData.append(
    "file",
    new File([lines.join("\n")], "shared-volume.jsonl", {
      type: "application/x-ndjson",
    })
  );

  const uploadResponse = await fetch(
    `${APP_URL}/api/investigations/${investigationId}/upload`,
    {
      method: "POST",
      headers: { Cookie: cookie, Origin: APP_ORIGIN },
      body: formData,
    }
  );
  const uploadBody = (await uploadResponse.json().catch(() => null)) as {
    jobId?: string;
    error?: { code?: string; message?: string };
  } | null;
  assert(
    uploadResponse.status === 202,
    `Upload returned ${uploadResponse.status}: ${JSON.stringify(uploadBody)}`
  );
  const jobId = uploadBody?.jobId;
  assert(jobId, "Upload response did not include jobId");
  assert(jobId.startsWith("ingest-"), `Unexpected jobId: ${jobId}`);
  const uploadId = jobId.slice("ingest-".length);
  const storageKey = `${investigationId}-${uploadId}.jsonl`;
  console.log(
    `[verify] Upload accepted (job=${jobId}, storageKey=${storageKey})`
  );

  const deadline = Date.now() + 45_000;
  let status = "PENDING";
  let finalStatus: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    const response = await apiJson<Record<string, unknown>>(
      cookie,
      `/api/investigations/${investigationId}/status`
    );
    assert(response.status === 200, `Status returned ${response.status}`);
    finalStatus = response.body;
    status = String(finalStatus?.status ?? "");
    if (status === "COMPLETED" || status === "FAILED") {
      break;
    }
    await sleep(500);
  }

  assert(
    status === "COMPLETED",
    `Investigation did not complete (status=${status}, last=${JSON.stringify(finalStatus)})`
  );
  assert(
    finalStatus?.totalEvents === 3,
    `Expected 3 events, got ${String(finalStatus?.totalEvents)}`
  );
  assert(
    finalStatus?.malformedLines === 1,
    `Expected 1 malformed line, got ${String(finalStatus?.malformedLines)}`
  );
  console.log(
    "[verify] Worker processed the uploaded file: 3 events, 1 malformed line skipped"
  );

  const events = await apiJson<{
    total?: number;
    items?: Array<{ level?: string; message?: string }>;
  }>(
    cookie,
    `/api/investigations/${investigationId}/events?page=1&pageSize=10&sort=severity`
  );
  assert(events.status === 200, `Events returned ${events.status}`);
  assert(events.body?.total === 3, `Expected events total=3, got ${events.body?.total}`);
  const firstEvent = events.body?.items?.[0];
  assert(
    firstEvent?.level === "ERROR" && firstEvent.message?.includes(marker),
    "Expected the ERROR event from the uploaded file first under severity sort"
  );

  const analysis = await apiJson<{ totalEvents?: number; errorEvents?: number }>(
    cookie,
    `/api/investigations/${investigationId}/analysis`
  );
  assert(analysis.status === 200, `Analysis returned ${analysis.status}`);
  assert(
    analysis.body?.totalEvents === 3 && analysis.body?.errorEvents === 1,
    `Unexpected analysis payload: ${JSON.stringify(analysis.body)}`
  );
  console.log(
    "[verify] Events API and deterministic analysis reflect the processed upload"
  );

  const deleted = await fetch(
    `${APP_URL}/api/investigations/${investigationId}`,
    {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: APP_ORIGIN },
    }
  );
  assert(
    deleted.status === 204,
    `DELETE investigation returned ${deleted.status}`
  );
  verificationInvestigationId = null;

  // The worker removes the temp file after terminal persistence; allow a short
  // window for cleanup in case deletion raced with the worker teardown.
  await sleep(1000);
  checkCleanedUp(storageKey);

  await fetch(`${APP_URL}/api/auth/logout`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: APP_ORIGIN },
  });
  verificationCookie = null;

  console.log("[verify] Shared upload volume lifecycle verified successfully");
}

main().catch(async (error) => {
  console.error(
    "[verify] FAILED:",
    error instanceof Error ? error.message : error
  );
  if (verificationCookie && verificationInvestigationId) {
    await fetch(
      `${APP_URL}/api/investigations/${verificationInvestigationId}`,
      {
        method: "DELETE",
        headers: { Cookie: verificationCookie, Origin: APP_ORIGIN },
      }
    ).catch(() => undefined);
  }
  if (verificationCookie) {
    await fetch(`${APP_URL}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: verificationCookie, Origin: APP_ORIGIN },
    }).catch(() => undefined);
  }
  process.exitCode = 1;
});
