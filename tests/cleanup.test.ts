import "dotenv/config";

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";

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
const tempDirs: string[] = [];
const workspaceIds: string[] = [];

async function useTempUploadDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "tracelens-cleanup-"));
  tempDirs.push(dir);
  process.env.UPLOAD_DIR = dir;
  return dir;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  if (workspaceIds.length > 0) {
    const { investigations, workspaces } = await import("@/db/schema");
    await db!
      .delete(investigations)
      .where(inArray(investigations.workspaceId, workspaceIds));
    await db!
      .delete(workspaces)
      .where(inArray(workspaces.id, workspaceIds));
    workspaceIds.length = 0;
  }
});

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
  if (originalUploadDir === undefined) {
    delete process.env.UPLOAD_DIR;
  } else {
    process.env.UPLOAD_DIR = originalUploadDir;
  }
});

describe.skipIf(!dbAvailable)("upload file cleanup", () => {
  test("deleting an investigation returns storage keys and removes every upload file", async () => {
    const { workspaces, investigations, investigationUploads } = await import(
      "@/db/schema"
    );
    const { createInvestigation } = await import("@/db/investigations");
    const {
      claimInvestigationUpload,
      markUploadProcessing,
      completeUploadById,
    } = await import("@/db/uploads");
    const { deleteInvestigationForWorkspace } = await import(
      "@/db/investigations"
    );
    const { deleteUploadedFilesBestEffort } = await import("@/lib/storage");

    const uploadDir = await useTempUploadDir();
    const workspaceId = randomUUID();
    workspaceIds.push(workspaceId);
    await db!.insert(workspaces).values({ id: workspaceId });
    const investigation = await createInvestigation(workspaceId, "Delete me");

    const activeUploadId = randomUUID();
    const activeKey = `${investigation.id}-${activeUploadId}.jsonl`;
    await claimInvestigationUpload({
      workspaceId,
      investigationId: investigation.id,
      uploadId: activeUploadId,
      filename: "first.jsonl",
      storageKey: activeKey,
    });
    await markUploadProcessing(activeUploadId);
    await completeUploadById(activeUploadId, {
      totalEvents: 1,
      malformedLines: 0,
    });
    await writeFile(path.join(uploadDir, activeKey), "{}\n", "utf8");

    const pendingUploadId = randomUUID();
    const pendingKey = `${investigation.id}-${pendingUploadId}.jsonl`;
    await claimInvestigationUpload({
      workspaceId,
      investigationId: investigation.id,
      uploadId: pendingUploadId,
      filename: "second.jsonl",
      storageKey: pendingKey,
    });
    await writeFile(path.join(uploadDir, pendingKey), "{}\n", "utf8");

    const result = await deleteInvestigationForWorkspace(
      workspaceId,
      investigation.id
    );
    expect(result.deleted).toBe(true);
    expect(result.storageKeys.sort()).toEqual([activeKey, pendingKey].sort());

    await deleteUploadedFilesBestEffort(result.storageKeys, "test deletion");

    expect(await fileExists(path.join(uploadDir, activeKey))).toBe(false);
    expect(await fileExists(path.join(uploadDir, pendingKey))).toBe(false);

    const remainingUploads = await db!
      .select()
      .from(investigationUploads)
      .where(eq(investigationUploads.investigationId, investigation.id));
    expect(remainingUploads).toEqual([]);
    const remainingInvestigation = await db!
      .select()
      .from(investigations)
      .where(eq(investigations.id, investigation.id));
    expect(remainingInvestigation).toEqual([]);
  });

  test("sweep removes terminal and aged orphan files, keeps active uploads and unrelated files", async () => {
    const { workspaces } = await import("@/db/schema");
    const { createInvestigation } = await import("@/db/investigations");
    const {
      claimInvestigationUpload,
      markUploadProcessing,
      failUploadById,
    } = await import("@/db/uploads");
    const { sweepUploadFiles, ORPHAN_UPLOAD_FILE_GRACE_MS } = await import(
      "@/lib/ingestion-reconcile"
    );

    const uploadDir = await useTempUploadDir();
    const workspaceId = randomUUID();
    workspaceIds.push(workspaceId);
    await db!.insert(workspaces).values({ id: workspaceId });
    const investigation = await createInvestigation(workspaceId, "Sweep test");

    const failedUploadId = randomUUID();
    const failedKey = `${investigation.id}-${failedUploadId}.jsonl`;
    await claimInvestigationUpload({
      workspaceId,
      investigationId: investigation.id,
      uploadId: failedUploadId,
      filename: "failed.jsonl",
      storageKey: failedKey,
    });
    await markUploadProcessing(failedUploadId);
    await failUploadById(failedUploadId, "failed");
    await writeFile(path.join(uploadDir, failedKey), "{}\n", "utf8");

    const pendingUploadId = randomUUID();
    const pendingKey = `${investigation.id}-${pendingUploadId}.jsonl`;
    await claimInvestigationUpload({
      workspaceId,
      investigationId: investigation.id,
      uploadId: pendingUploadId,
      filename: "pending.jsonl",
      storageKey: pendingKey,
    });
    await writeFile(path.join(uploadDir, pendingKey), "{}\n", "utf8");

    const orphanKey = `${randomUUID()}-${randomUUID()}.jsonl`;
    await writeFile(path.join(uploadDir, orphanKey), "{}\n", "utf8");
    const unrelatedFile = path.join(uploadDir, "notes.txt");
    await writeFile(unrelatedFile, "keep me", "utf8");

    // Recent orphan is protected by the grace period.
    await sweepUploadFiles();
    expect(await fileExists(path.join(uploadDir, failedKey))).toBe(false);
    expect(await fileExists(path.join(uploadDir, pendingKey))).toBe(true);
    expect(await fileExists(path.join(uploadDir, orphanKey))).toBe(true);
    expect(await fileExists(unrelatedFile)).toBe(true);

    // Once the orphan is older than the grace period it is removed.
    await sweepUploadFiles({
      now: new Date(Date.now() + ORPHAN_UPLOAD_FILE_GRACE_MS + 1000),
    });
    expect(await fileExists(path.join(uploadDir, orphanKey))).toBe(false);
    expect(await fileExists(path.join(uploadDir, pendingKey))).toBe(true);
    expect(await fileExists(unrelatedFile)).toBe(true);
  });
});
