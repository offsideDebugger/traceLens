import { and, eq, gt, lt } from "drizzle-orm";
import db from "@/db/dbClient";
import { sessions, users, workspaces } from "@/db/schema";

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

export interface AuthContext {
  userId: string;
  email: string;
  workspaceId: string;
  sessionId: string;
  expiresAt: Date;
}

function hasPgErrorCode(error: unknown, expectedCode: string): boolean {
  let current: unknown = error;

  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return false;
    }

    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === expectedCode) {
      return true;
    }

    current = candidate.cause;
  }

  return false;
}

/**
 * Creates an account and its personal workspace atomically. Returns null when
 * the normalized email is already registered. Existing anonymous workspaces
 * are untouched (their owner_user_id remains NULL).
 */
export async function createUserWithWorkspace(
  email: string,
  passwordHash: string
): Promise<{ user: UserRow; workspaceId: string } | null> {
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ email, passwordHash })
        .returning();

      if (!user) {
        throw new Error("Failed to create user");
      }

      const [workspace] = await tx
        .insert(workspaces)
        .values({ ownerUserId: user.id })
        .returning({ id: workspaces.id });

      if (!workspace) {
        throw new Error("Failed to create workspace");
      }

      return { user, workspaceId: workspace.id };
    });
  } catch (error) {
    if (hasPgErrorCode(error, "23505")) {
      return null;
    }
    throw error;
  }
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  return user ?? null;
}

export async function createSession(params: {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}): Promise<SessionRow> {
  const [session] = await db
    .insert(sessions)
    .values({
      userId: params.userId,
      tokenHash: params.tokenHash,
      expiresAt: params.expiresAt,
    })
    .returning();

  if (!session) {
    throw new Error("Failed to create session");
  }

  return session;
}

export async function deleteExpiredSessions(): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

export async function getAuthContextBySessionTokenHash(
  tokenHash: string
): Promise<AuthContext | null> {
  const [row] = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      userId: users.id,
      email: users.email,
      workspaceId: workspaces.id,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .innerJoin(workspaces, eq(workspaces.ownerUserId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        gt(sessions.expiresAt, new Date())
      )
    )
    .limit(1);

  return row ?? null;
}

export async function deleteSessionByTokenHash(
  tokenHash: string
): Promise<boolean> {
  const rows = await db
    .delete(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .returning({ id: sessions.id });

  return rows.length > 0;
}
