import "dotenv/config";

import {
  afterAll,
  afterEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import db from "@/db/dbClient";
import {
  createSession,
  createUserWithWorkspace,
} from "@/db/auth";
import { sessions, users, workspaces } from "@/db/schema";
import {
  SESSION_COOKIE_NAME,
  authenticateRequest,
  buildSessionCookieHeader,
  generateSessionToken,
  hashSessionToken,
  isSameOriginRequest,
} from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";

let dbAvailable = false;
const createdUserIds: string[] = [];
const createdWorkspaceIds: string[] = [];
const createdLegacyWorkspaceIds: string[] = [];

try {
  await db.execute(sql`select 1`);
  dbAvailable = true;
} catch {
  dbAvailable = false;
}

afterAll(() => undefined);

/*
 * Register tests only after checking the DB at module load. Bun evaluates
 * describe.skipIf immediately, before lifecycle hooks run.
 */
describe.skipIf(!dbAvailable)("authentication and workspace ownership", () => {
  test("uses Argon2id password hashes and rejects incorrect passwords", async () => {
    const encoded = await hashPassword("correct horse battery staple");
    expect(encoded.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(encoded, "correct horse battery staple")).toBe(
      true
    );
    expect(await verifyPassword(encoded, "incorrect password")).toBe(false);
  });

  test("authenticates only valid, unexpired sessions and resolves the owned workspace", async () => {
    const passwordHash = await hashPassword("safe test password");
    const created = await createUserWithWorkspace(
      `auth-${randomUUID()}@example.test`,
      passwordHash
    );
    expect(created).not.toBeNull();
    if (!created) {
      throw new Error("Expected test user creation to succeed");
    }
    createdUserIds.push(created.user.id);
    createdWorkspaceIds.push(created.workspaceId);

    const token = generateSessionToken();
    await createSession({
      userId: created.user.id,
      tokenHash: hashSessionToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    });

    const request = new Request("http://localhost/api/investigations", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    const auth = await authenticateRequest(request);
    expect(auth?.userId).toBe(created.user.id);
    expect(auth?.workspaceId).toBe(created.workspaceId);

    const invalidRequest = new Request("http://localhost/api/investigations", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${"a".repeat(43)}` },
    });
    expect(await authenticateRequest(invalidRequest)).toBeNull();

    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.tokenHash, hashSessionToken(token)));
    expect(await authenticateRequest(request)).toBeNull();
  });

  test("logout invalidates a session and clears the browser cookie", async () => {
    const created = await createUserWithWorkspace(
      `logout-${randomUUID()}@example.test`,
      await hashPassword("safe test password")
    );
    expect(created).not.toBeNull();
    if (!created) {
      throw new Error("Expected test user creation to succeed");
    }
    createdUserIds.push(created.user.id);
    createdWorkspaceIds.push(created.workspaceId);

    const token = generateSessionToken();
    await createSession({
      userId: created.user.id,
      tokenHash: hashSessionToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    });

    const { POST } = await import("@/app/api/auth/logout/route");
    const response = await POST(
      new Request("http://localhost/api/auth/logout", {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
          origin: "http://localhost",
        },
      })
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");

    const request = new Request("http://localhost/api/investigations", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    expect(await authenticateRequest(request)).toBeNull();
  });

  test("login verifies credentials and returns an opaque session cookie", async () => {
    const email = `login-${randomUUID()}@example.test`;
    const password = "safe test password";
    const created = await createUserWithWorkspace(
      email,
      await hashPassword(password)
    );
    expect(created).not.toBeNull();
    if (!created) {
      throw new Error("Expected test user creation to succeed");
    }
    createdUserIds.push(created.user.id);
    createdWorkspaceIds.push(created.workspaceId);

    const { POST } = await import("@/app/api/auth/login/route");
    const response = await POST(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost",
        },
        body: JSON.stringify({ email, password }),
      })
    );
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const token = cookie?.match(/tracelens_session=([^;]+)/)?.[1];
    expect(token).toBeDefined();
    expect(
      await authenticateRequest(
        new Request("http://localhost/api/investigations", {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
        })
      )
    ).toMatchObject({ userId: created.user.id, workspaceId: created.workspaceId });
  });

  test("does not attach ownerless legacy workspaces to a new account", async () => {
    const legacyWorkspaceId = randomUUID();
    createdLegacyWorkspaceIds.push(legacyWorkspaceId);
    await db.insert(workspaces).values({ id: legacyWorkspaceId });

    const created = await createUserWithWorkspace(
      `legacy-${randomUUID()}@example.test`,
      await hashPassword("safe test password")
    );
    expect(created).not.toBeNull();
    if (!created) {
      throw new Error("Expected test user creation to succeed");
    }
    createdUserIds.push(created.user.id);
    createdWorkspaceIds.push(created.workspaceId);

    const legacyOwners = await db
      .select({ ownerUserId: workspaces.ownerUserId })
      .from(workspaces)
      .where(eq(workspaces.id, legacyWorkspaceId));
    expect(legacyOwners[0]?.ownerUserId).toBeNull();
    expect(legacyWorkspaceId).not.toBe(created.workspaceId);
  });

  test("session cookies are HttpOnly, SameSite=Lax, and Secure in production", () => {
    const env = process.env as Record<string, string | undefined>;
    const previousNodeEnv = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      const cookie = buildSessionCookieHeader(generateSessionToken());
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Secure");
      expect(cookie).toContain("Path=/");
    } finally {
      if (previousNodeEnv === undefined) {
        delete env.NODE_ENV;
      } else {
        env.NODE_ENV = previousNodeEnv;
      }
    }
  });

  test("CSRF checks require the configured HTTPS origin in production", () => {
    const env = process.env as Record<string, string | undefined>;
    const previousNodeEnv = env.NODE_ENV;
    const previousAppOrigin = env.APP_ORIGIN;
    env.NODE_ENV = "production";
    env.APP_ORIGIN = "https://tracelens.example.test";
    try {
      expect(
        isSameOriginRequest(
          new Request("https://tracelens.example.test/api/investigations", {
            method: "POST",
            headers: { origin: "https://tracelens.example.test" },
          })
        )
      ).toBe(true);
      expect(
        isSameOriginRequest(
          new Request("https://tracelens.example.test/api/investigations", {
            method: "POST",
            headers: { origin: "https://attacker.example.test" },
          })
        )
      ).toBe(false);
      delete env.APP_ORIGIN;
      expect(
        isSameOriginRequest(
          new Request("https://tracelens.example.test/api/investigations", {
            method: "POST",
            headers: { origin: "https://tracelens.example.test" },
          })
        )
      ).toBe(false);
    } finally {
      if (previousNodeEnv === undefined) {
        delete env.NODE_ENV;
      } else {
        env.NODE_ENV = previousNodeEnv;
      }
      if (previousAppOrigin === undefined) {
        delete env.APP_ORIGIN;
      } else {
        env.APP_ORIGIN = previousAppOrigin;
      }
    }
  });
});

afterEach(async () => {
  if (!dbAvailable) {
    return;
  }
  for (const workspaceId of createdWorkspaceIds.splice(0)) {
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  }
  for (const userId of createdUserIds.splice(0)) {
    await db.delete(users).where(eq(users.id, userId));
  }
  for (const workspaceId of createdLegacyWorkspaceIds.splice(0)) {
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  }
});
