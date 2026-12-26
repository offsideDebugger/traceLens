import "dotenv/config";

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inArray, sql } from "drizzle-orm";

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

describe.skipIf(!dbAvailable)("investigation workspace isolation", () => {
  const workspaceA = randomUUID();
  const workspaceB = randomUUID();
  let investigationAId = "";
  let investigationBId = "";

  beforeAll(async () => {
    const { workspaces } = await import("@/db/schema");
    const { createInvestigation } = await import("@/db/investigations");

    await db!.insert(workspaces).values([{ id: workspaceA }, { id: workspaceB }]);

    const investigationA = await createInvestigation(
      workspaceA,
      "Workspace A investigation"
    );
    const investigationB = await createInvestigation(
      workspaceB,
      "Workspace B investigation"
    );
    investigationAId = investigationA.id;
    investigationBId = investigationB.id;
  });

  afterAll(async () => {
    if (!db) return;
    const { investigations, workspaces } = await import("@/db/schema");

    await db
      .delete(investigations)
      .where(inArray(investigations.workspaceId, [workspaceA, workspaceB]));
    await db
      .delete(workspaces)
      .where(inArray(workspaces.id, [workspaceA, workspaceB]));
  });

  test("owner workspace can read its investigation", async () => {
    const { getInvestigationForWorkspace } = await import("@/db/investigations");

    const found = await getInvestigationForWorkspace(workspaceA, investigationAId);
    expect(found?.id).toBe(investigationAId);
  });

  test("another workspace cannot read an investigation by its UUID", async () => {
    const { getInvestigationForWorkspace } = await import("@/db/investigations");

    const found = await getInvestigationForWorkspace(workspaceB, investigationAId);
    expect(found).toBeNull();
  });

  test("listing only returns investigations for the current workspace", async () => {
    const { listInvestigationsForWorkspace } = await import(
      "@/db/investigations"
    );

    const listA = await listInvestigationsForWorkspace(workspaceA);
    const idsA = listA.map((row) => row.id);
    expect(idsA).toContain(investigationAId);
    expect(idsA).not.toContain(investigationBId);

    const listB = await listInvestigationsForWorkspace(workspaceB);
    const idsB = listB.map((row) => row.id);
    expect(idsB).toContain(investigationBId);
    expect(idsB).not.toContain(investigationAId);
  });

  test("another workspace cannot claim ingestion state for an investigation", async () => {
    const { claimInvestigationUpload } = await import("@/db/uploads");
    const { getInvestigationViewForWorkspace } = await import(
      "@/db/investigations"
    );

    const claim = await claimInvestigationUpload({
      workspaceId: workspaceB,
      investigationId: investigationAId,
      uploadId: randomUUID(),
      filename: "hijacked.jsonl",
      storageKey: "hijacked.jsonl",
    });
    expect(claim).toEqual({ outcome: "not_found" });

    const unchanged = await getInvestigationViewForWorkspace(
      workspaceA,
      investigationAId
    );
    expect(unchanged?.latestUpload).toBeNull();
  });

  test("another workspace cannot rename or delete an investigation", async () => {
    const {
      getInvestigationForWorkspace,
      updateInvestigationNameForWorkspace,
      deleteInvestigationForWorkspace,
    } = await import("@/db/investigations");

    const renamed = await updateInvestigationNameForWorkspace(
      workspaceB,
      investigationAId,
      "Hijacked"
    );
    expect(renamed).toBeNull();

    const deleted = await deleteInvestigationForWorkspace(
      workspaceB,
      investigationAId
    );
    expect(deleted).toEqual({ deleted: false, storageKeys: [] });

    const unchanged = await getInvestigationForWorkspace(
      workspaceA,
      investigationAId
    );
    expect(unchanged?.name).toBe("Workspace A investigation");
  });

  test("owner can rename and delete an investigation", async () => {
    const {
      createInvestigation,
      deleteInvestigationForWorkspace,
      getInvestigationForWorkspace,
      updateInvestigationNameForWorkspace,
    } = await import("@/db/investigations");

    const created = await createInvestigation(workspaceA, "Rename me");

    const renamed = await updateInvestigationNameForWorkspace(
      workspaceA,
      created.id,
      "Renamed investigation"
    );
    expect(renamed?.name).toBe("Renamed investigation");

    expect(
      await deleteInvestigationForWorkspace(workspaceA, created.id)
    ).toEqual({ deleted: true, storageKeys: [] });
    expect(
      await getInvestigationForWorkspace(workspaceA, created.id)
    ).toBeNull();
    expect(
      await deleteInvestigationForWorkspace(workspaceA, created.id)
    ).toEqual({ deleted: false, storageKeys: [] });
  });

  test("request validation rejects a body-supplied workspaceId", async () => {
    const { createInvestigationSchema } = await import("@/lib/validation");

    const parsed = createInvestigationSchema.safeParse({
      name: "New investigation",
      workspaceId: workspaceA,
    });
    expect(parsed.success).toBe(false);
  });
});
