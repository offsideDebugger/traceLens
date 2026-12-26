import { Redis } from "ioredis";
import { errorResponse } from "@/lib/api";

export type RateLimitScope = "login" | "upload" | "ai_run";

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
}

export interface RateLimitStoreResult {
  count: number;
  ttlMs: number;
}

export interface RateLimitStore {
  increment(key: string, windowMs: number): Promise<RateLimitStoreResult>;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  storeUnavailable: boolean;
}

const DEFAULT_POLICIES: Record<RateLimitScope, RateLimitPolicy> = {
  login: { limit: 10, windowMs: 15 * 60_000 },
  upload: { limit: 10, windowMs: 60_000 },
  ai_run: { limit: 5, windowMs: 60_000 },
};

const RATE_LIMIT_TIMEOUT_MS = 1000;
const RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 5;
const RATE_LIMIT_KEY_PREFIX = "tracelens:ratelimit";

const INCREMENT_SCRIPT = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
return {current, ttl}
`;

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getRateLimitPolicy(scope: RateLimitScope): RateLimitPolicy {
  const defaults = DEFAULT_POLICIES[scope];

  if (scope === "login") {
    return {
      limit: parsePositiveIntEnv("RATE_LIMIT_LOGIN_MAX", defaults.limit),
      windowMs: parsePositiveIntEnv(
        "RATE_LIMIT_LOGIN_WINDOW_MS",
        defaults.windowMs
      ),
    };
  }

  if (scope === "upload") {
    return {
      limit: parsePositiveIntEnv("RATE_LIMIT_UPLOAD_MAX", defaults.limit),
      windowMs: parsePositiveIntEnv(
        "RATE_LIMIT_UPLOAD_WINDOW_MS",
        defaults.windowMs
      ),
    };
  }

  return {
    limit: parsePositiveIntEnv("RATE_LIMIT_AI_MAX", defaults.limit),
    windowMs: parsePositiveIntEnv(
      "RATE_LIMIT_AI_WINDOW_MS",
      defaults.windowMs
    ),
  };
}

function getRateLimitRedisUrl(): string {
  return process.env.REDIS_URL?.trim() || "redis://localhost:6379";
}

const globalForRateLimit = globalThis as unknown as {
  traceLensRateLimitRedis?: Redis;
  traceLensRateLimitRedisUrl?: string;
};

export function getRateLimitRedis(): Redis {
  const url = getRateLimitRedisUrl();
  if (
    globalForRateLimit.traceLensRateLimitRedis &&
    globalForRateLimit.traceLensRateLimitRedisUrl === url
  ) {
    return globalForRateLimit.traceLensRateLimitRedis;
  }

  const client = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
  });
  client.on("error", (error) => {
    console.error("[rate-limit] Redis error:", error.message);
  });

  globalForRateLimit.traceLensRateLimitRedis = client;
  globalForRateLimit.traceLensRateLimitRedisUrl = url;
  return client;
}

export async function closeRateLimitRedis(): Promise<void> {
  const client = globalForRateLimit.traceLensRateLimitRedis;
  globalForRateLimit.traceLensRateLimitRedis = undefined;
  globalForRateLimit.traceLensRateLimitRedisUrl = undefined;
  if (client) {
    await client.quit().catch(() => client.disconnect());
  }
}

export const redisRateLimitStore: RateLimitStore = {
  async increment(key: string, windowMs: number): Promise<RateLimitStoreResult> {
    const client = getRateLimitRedis();
    const result = (await client.eval(
      INCREMENT_SCRIPT,
      1,
      key,
      String(windowMs)
    )) as [number | string, number | string];

    const count = Number(result?.[0] ?? 0);
    const ttlMs = Number(result?.[1] ?? windowMs);
    return {
      count: Number.isFinite(count) ? count : 0,
      ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : windowMs,
    };
  },
};

export function getRateLimitKey(
  scope: RateLimitScope,
  workspaceId: string
): string {
  return `${RATE_LIMIT_KEY_PREFIX}:${scope}:${workspaceId}`;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Rate limit store timed out"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export interface CheckRateLimitOptions {
  policy?: RateLimitPolicy;
  store?: RateLimitStore;
}

/**
 * Fixed-window limiter keyed by the given subject (workspace id for upload/AI
 * runs, hashed login identifier for auth endpoints). Redis failures or
 * timeouts fail closed: the caller receives a controlled 503 instead of
 * bypassing throttling on sensitive or expensive endpoints.
 */
export async function checkRateLimit(
  scope: RateLimitScope,
  subject: string,
  options: CheckRateLimitOptions = {}
): Promise<RateLimitDecision> {
  const policy = options.policy ?? getRateLimitPolicy(scope);
  const store = options.store ?? redisRateLimitStore;
  const key = getRateLimitKey(scope, subject);

  let result: RateLimitStoreResult;
  try {
    result = await withTimeout(
      store.increment(key, policy.windowMs),
      RATE_LIMIT_TIMEOUT_MS
    );
  } catch (error) {
    console.error(
      `[rate-limit] ${scope} limit check failed closed for subject ${subject}:`,
      error instanceof Error ? error.message : error
    );
    return {
      allowed: false,
      limit: policy.limit,
      remaining: 0,
      retryAfterSeconds: RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
      storeUnavailable: true,
    };
  }

  const count = Math.max(0, result.count);
  const allowed = count <= policy.limit;
  const ttlMs =
    Number.isFinite(result.ttlMs) && result.ttlMs > 0
      ? result.ttlMs
      : policy.windowMs;

  return {
    allowed,
    limit: policy.limit,
    remaining: Math.max(0, policy.limit - count),
    retryAfterSeconds: allowed
      ? 0
      : Math.max(1, Math.ceil(ttlMs / 1000)),
    storeUnavailable: false,
  };
}

export function rateLimitExceededResponse(decision: RateLimitDecision): Response {
  const seconds = Math.max(1, decision.retryAfterSeconds);
  return errorResponse(
    429,
    "RATE_LIMITED",
    `Too many requests. Please try again in ${seconds} second${seconds === 1 ? "" : "s"}.`,
    {
      retryAfterSeconds: seconds,
      limit: decision.limit,
    },
    { "Retry-After": String(seconds) }
  );
}

export function rateLimitUnavailableResponse(): Response {
  return errorResponse(
    503,
    "RATE_LIMIT_UNAVAILABLE",
    "Rate limiting is temporarily unavailable. Please try again shortly.",
    { retryAfterSeconds: RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS },
    { "Retry-After": String(RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS) }
  );
}

export function rateLimitResponse(decision: RateLimitDecision): Response {
  return decision.storeUnavailable
    ? rateLimitUnavailableResponse()
    : rateLimitExceededResponse(decision);
}
