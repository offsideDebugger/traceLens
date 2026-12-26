import { createHash, randomBytes } from "node:crypto";
import {
  createSession,
  deleteExpiredSessions,
  deleteSessionByTokenHash,
  getAuthContextBySessionTokenHash,
  type AuthContext,
} from "@/db/auth";
import { errorResponse } from "@/lib/api";

export const SESSION_COOKIE_NAME = "tracelens_session";
export const SESSION_TTL_MS = 60 * 60 * 24 * 7 * 1000; // 7 days
export const SESSION_COOKIE_MAX_AGE_SECONDS = SESSION_TTL_MS / 1000;

// 32 random bytes encoded as unpadded base64url.
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
}

export function getSessionCookieOptions(): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
  };
}

function serializeSessionCookie(
  value: string,
  options: SessionCookieOptions
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAge}`,
  ];

  if (options.maxAge === 0) {
    parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  }
  if (options.httpOnly) {
    parts.push("HttpOnly");
  }
  parts.push(`SameSite=${options.sameSite === "lax" ? "Lax" : options.sameSite}`);
  if (options.secure) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

export function buildSessionCookieHeader(token: string): string {
  return serializeSessionCookie(token, getSessionCookieOptions());
}

export function buildClearedSessionCookieHeader(): string {
  return serializeSessionCookie("", {
    ...getSessionCookieOptions(),
    maxAge: 0,
  });
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function parseCookieHeader(
  header: string | null | undefined
): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    if (!name) {
      continue;
    }
    try {
      cookies.set(name, decodeURIComponent(rawValue));
    } catch {
      cookies.set(name, rawValue);
    }
  }

  return cookies;
}

export function getSessionTokenFromRequest(request: Request): string | null {
  const token = parseCookieHeader(request.headers.get("cookie"))
    .get(SESSION_COOKIE_NAME)
    ?.trim();
  return token && SESSION_TOKEN_PATTERN.test(token) ? token : null;
}

export async function authenticateRequest(
  request: Request
): Promise<AuthContext | null> {
  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return null;
  }

  return getAuthContextBySessionTokenHash(hashSessionToken(token));
}

export async function issueSessionForUser(
  userId: string
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await createSession({
    userId,
    tokenHash: hashSessionToken(token),
    expiresAt,
  });

  // Opportunistic cleanup; expired rows already fail authentication.
  void deleteExpiredSessions().catch((error) => {
    console.error("[auth] Failed to prune expired sessions:", error);
  });

  return { token, expiresAt };
}

export async function revokeSessionFromRequest(
  request: Request
): Promise<boolean> {
  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return false;
  }
  return deleteSessionByTokenHash(hashSessionToken(token));
}

/**
 * Hashes the normalized email before using it in a Redis rate-limit key so
 * the key does not contain a plaintext identifier.
 */
export function getLoginRateLimitSubject(normalizedEmail: string): string {
  return createHash("sha256").update(normalizedEmail).digest("hex");
}

/**
 * Same-origin check for state-changing requests. When APP_ORIGIN is configured
 * it is the sole accepted origin; otherwise the request's own origin is used
 * (local development/tests). Both Origin and Referer are accepted; requests
 * with neither are rejected.
 */
export function isSameOriginRequest(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }

  const configuredOrigin = process.env.APP_ORIGIN?.trim();
  let allowedOrigin: string;
  if (configuredOrigin) {
    try {
      const configuredUrl = new URL(configuredOrigin);
      const loopbackHttp =
        configuredUrl.protocol === "http:" &&
        (configuredUrl.hostname === "localhost" ||
          configuredUrl.hostname === "127.0.0.1");
      if (
        process.env.NODE_ENV === "production" &&
        configuredUrl.protocol !== "https:" &&
        !loopbackHttp
      ) {
        return false;
      }
      allowedOrigin = configuredUrl.origin;
    } catch {
      return false;
    }
  } else {
    // Never derive the production trust boundary from Host/Forwarded headers.
    if (process.env.NODE_ENV === "production") {
      return false;
    }
    try {
      allowedOrigin = new URL(request.url).origin;
    } catch {
      return false;
    }
  }

  const origin = request.headers.get("origin");
  if (origin) {
    if (origin === "null") {
      return false;
    }
    try {
      return new URL(origin).origin === allowedOrigin;
    } catch {
      return false;
    }
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === allowedOrigin;
    } catch {
      return false;
    }
  }

  return false;
}

export function csrfFailureResponse(): Response {
  return errorResponse(
    403,
    "CSRF_VALIDATION_FAILED",
    "Cross-site request blocked"
  );
}

export function rejectCrossOriginRequest(request: Request): Response | null {
  return isSameOriginRequest(request) ? null : csrfFailureResponse();
}
