import { and, desc, eq } from "drizzle-orm";
import db from "@/db/dbClient";
import { investigationUploads, investigations } from "@/db/schema";
import {
  getUploadsForInvestigations,
  type InvestigationUploadRow,
} from "@/db/uploads";

export type InvestigationRow = typeof investigations.$inferSelect;

export interface InvestigationView {
  investigation: InvestigationRow;
  activeUpload: InvestigationUploadRow | null;
  latestUpload: InvestigationUploadRow | null;
}

export async function createInvestigation(
  workspaceId: string,
  name: string
): Promise<InvestigationRow> {
  const [investigation] = await db
    .insert(investigations)
    .values({ workspaceId, name })
    .returning();

  if (!investigation) {
    throw new Error("Failed to create investigation");
  }

  return investigation;
}

export async function listInvestigationsForWorkspace(
  workspaceId: string
): Promise<InvestigationRow[]> {
  return db
    .select()
    .from(investigations)
    .where(eq(investigations.workspaceId, workspaceId))
    .orderBy(desc(investigations.createdAt));
}

function buildInvestigationView(
  investigation: InvestigationRow,
  uploads: InvestigationUploadRow[]
): InvestigationView {
  const activeUpload = uploads.find((upload) => upload.isActive) ?? null;
  const latestUpload = uploads[0] ?? null;

  return { investigation, activeUpload, latestUpload };
}

export async function listInvestigationViewsForWorkspace(
  workspaceId: string
): Promise<InvestigationView[]> {
  const rows = await listInvestigationsForWorkspace(workspaceId);
  const uploads = await getUploadsForInvestigations(rows.map((row) => row.id));
  const uploadsByInvestigation = new Map<string, InvestigationUploadRow[]>();

  for (const upload of uploads) {
    const existing = uploadsByInvestigation.get(upload.investigationId);
    if (existing) {
      existing.push(upload);
    } else {
      uploadsByInvestigation.set(upload.investigationId, [upload]);
    }
  }

  return rows.map((investigation) =>
    buildInvestigationView(
      investigation,
      uploadsByInvestigation.get(investigation.id) ?? []
    )
  );
}

/**
 * Scoped lookup: the id alone never grants access. Both the investigation id
 * and the current workspace id must match.
 */
export async function getInvestigationForWorkspace(
  workspaceId: string,
  investigationId: string
): Promise<InvestigationRow | null> {
  const [investigation] = await db
    .select()
    .from(investigations)
    .where(
      and(
        eq(investigations.id, investigationId),
        eq(investigations.workspaceId, workspaceId)
      )
    )
    .limit(1);

  return investigation ?? null;
}

export async function getInvestigationViewForWorkspace(
  workspaceId: string,
  investigationId: string
): Promise<InvestigationView | null> {
  const investigation = await getInvestigationForWorkspace(
    workspaceId,
    investigationId
  );
  if (!investigation) {
    return null;
  }

  const uploads = await getUploadsForInvestigations([investigationId]);
  return buildInvestigationView(investigation, uploads);
}

export async function updateInvestigationNameForWorkspace(
  workspaceId: string,
  investigationId: string,
  name: string
): Promise<InvestigationRow | null> {
  const [investigation] = await db
    .update(investigations)
    .set({ name })
    .where(
      and(
        eq(investigations.id, investigationId),
        eq(investigations.workspaceId, workspaceId)
      )
    )
    .returning();

  return investigation ?? null;
}

export interface DeleteInvestigationResult {
  deleted: boolean;
  storageKeys: string[];
}

/**
 * Deletes a workspace-scoped investigation and returns the storage keys of its
 * upload generations so the caller can remove staged/completed files after the
 * database transaction commits. Locking the investigation row serializes with
 * upload claim/completion/failure transitions.
 */
export async function deleteInvestigationForWorkspace(
  workspaceId: string,
  investigationId: string
): Promise<DeleteInvestigationResult> {
  return db.transaction(async (tx) => {
    const [investigation] = await tx
      .select({ id: investigations.id })
      .from(investigations)
      .where(
        and(
          eq(investigations.id, investigationId),
          eq(investigations.workspaceId, workspaceId)
        )
      )
      .limit(1)
      .for("update");

    if (!investigation) {
      return { deleted: false, storageKeys: [] };
    }

    const uploads = await tx
      .select({ storageKey: investigationUploads.storageKey })
      .from(investigationUploads)
      .where(eq(investigationUploads.investigationId, investigationId));

    await tx
      .delete(investigations)
      .where(
        and(
          eq(investigations.id, investigationId),
          eq(investigations.workspaceId, workspaceId)
        )
      );

    return {
      deleted: true,
      storageKeys: uploads
        .map((upload) => upload.storageKey)
        .filter((key): key is string => Boolean(key)),
    };
  });
}
