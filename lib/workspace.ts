import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import db from "@/db/dbClient";
import { workspaces } from "@/db/schema";
import { isUuid } from "@/lib/validation";

export const WORKSPACE_COOKIE_NAME = "trace_lens_workspace";
export const WORKSPACE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

export function getWorkspaceCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: WORKSPACE_COOKIE_MAX_AGE,
  };
}

async function readExistingWorkspaceId(): Promise<string | null> {
  const cookieStore = await cookies();
  const rawId = cookieStore.get(WORKSPACE_COOKIE_NAME)?.value;

  if (!isUuid(rawId)) {
    return null;
  }

  const [workspace] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, rawId))
    .limit(1);

  return workspace?.id ?? null;
}

/**
 * Returns the current anonymous workspace id without creating one.
 * Used by detail/status/upload routes so an unknown visitor cannot claim
 * another workspace's investigation.
 */
export async function getCurrentWorkspaceId(): Promise<string | null> {
  return readExistingWorkspaceId();
}

/**
 * Reads the HTTP-only workspace cookie or creates a fresh workspace and
 * writes the cookie. Must only be called from a Route Handler or Server
 * Function, where cookies can be set.
 */
export async function getOrCreateWorkspaceId(): Promise<string> {
  const existingId = await readExistingWorkspaceId();

  if (existingId) {
    return existingId;
  }

  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId });

  const cookieStore = await cookies();
  cookieStore.set(
    WORKSPACE_COOKIE_NAME,
    workspaceId,
    getWorkspaceCookieOptions()
  );

  return workspaceId;
}
