import { afterAll, describe, expect, test } from "bun:test";
import {
  checkRateLimit,
  closeRateLimitRedis,
  getRateLimitKey,
  getRateLimitPolicy,
  rateLimitExceededResponse,
  rateLimitResponse,
  type RateLimitStore,
} from "@/lib/rate-limit";

afterAll(async () => {
  await closeRateLimitRedis().catch(() => undefined);
});

function createMemoryStore(): {
  store: RateLimitStore;
  calls: Array<{ key: string; windowMs: number }>;
} {
  const counters = new Map<string, number>();
  const calls: Array<{ key: string; windowMs: number }> = [];
  return {
    calls,
    store: {
      async increment(key, windowMs) {
        calls.push({ key, windowMs });
        const count = (counters.get(key) ?? 0) + 1;
        counters.set(key, count);
        return { count, ttlMs: 30_000 };
      },
    },
  };
}

describe("workspace rate limiting", () => {
  test("allows requests up to the limit and rejects the next request with retry-after", async () => {
    const { store, calls } = createMemoryStore();
    const policy = { limit: 2, windowMs: 60_000 };

    const first = await checkRateLimit("upload", "workspace-a", {
      policy,
      store,
    });
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);
      expect(first.storeUnavailable).toBe(false);

    const second = await checkRateLimit("upload", "workspace-a", {
      policy,
      store,
    });
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);

    const third = await checkRateLimit("upload", "workspace-a", {
      policy,
      store,
    });
    expect(third.allowed).toBe(false);
    expect(third.remaining).toBe(0);
    expect(third.retryAfterSeconds).toBe(30);
    expect(calls).toHaveLength(3);
    expect(calls[0]?.key).toBe("tracelens:ratelimit:upload:workspace-a");
    expect(calls[0]?.windowMs).toBe(60_000);

    const otherWorkspace = await checkRateLimit("upload", "workspace-b", {
      policy,
      store,
    });
    expect(otherWorkspace.allowed).toBe(true);

    const aiDecision = await checkRateLimit("ai_run", "workspace-a", {
      policy,
      store,
    });
    expect(aiDecision.allowed).toBe(true);
    expect(aiDecision.limit).toBe(2);
    expect(calls[calls.length - 1]?.key).toBe(
      "tracelens:ratelimit:ai_run:workspace-a"
    );
  });

  test("fails closed and returns a controlled 503 when the store errors", async () => {
    const failingStore: RateLimitStore = {
      async increment() {
        throw new Error("redis unavailable");
      },
    };

    const decision = await checkRateLimit("ai_run", "workspace-a", {
      policy: { limit: 3, windowMs: 60_000 },
      store: failingStore,
    });

    expect(decision.allowed).toBe(false);
    expect(decision.storeUnavailable).toBe(true);
    expect(decision.limit).toBe(3);
    expect(decision.remaining).toBe(0);
    expect(decision.retryAfterSeconds).toBe(5);

    const response = rateLimitResponse(decision);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect((await response.json()).error.code).toBe("RATE_LIMIT_UNAVAILABLE");
  });

  test("builds a safe 429 response with Retry-After header and error JSON", async () => {
    const response = rateLimitExceededResponse({
      allowed: false,
      limit: 5,
      remaining: 0,
      retryAfterSeconds: 45,
      storeUnavailable: false,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("45");
    const body = (await response.json()) as {
      error: {
        code: string;
        message: string;
        details: { retryAfterSeconds: number; limit: number };
      };
    };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.message).toContain("45 seconds");
    expect(body.error.details).toEqual({ retryAfterSeconds: 45, limit: 5 });
  });

  test("reads policy overrides from environment and falls back on invalid values", () => {
    const previousMax = process.env.RATE_LIMIT_AI_MAX;
    const previousWindow = process.env.RATE_LIMIT_AI_WINDOW_MS;
    const previousUploadMax = process.env.RATE_LIMIT_UPLOAD_MAX;
    try {
      process.env.RATE_LIMIT_AI_MAX = "7";
      process.env.RATE_LIMIT_AI_WINDOW_MS = "not-a-number";
      process.env.RATE_LIMIT_UPLOAD_MAX = "0";

      expect(getRateLimitPolicy("ai_run")).toEqual({
        limit: 7,
        windowMs: 60_000,
      });
      expect(getRateLimitPolicy("upload")).toEqual({
        limit: 10,
        windowMs: 60_000,
      });
    } finally {
      const restore = (key: string, value: string | undefined) => {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      };
      restore("RATE_LIMIT_AI_MAX", previousMax);
      restore("RATE_LIMIT_AI_WINDOW_MS", previousWindow);
      restore("RATE_LIMIT_UPLOAD_MAX", previousUploadMax);
    }

    expect(getRateLimitKey("ai_run", "ws-1")).toBe(
      "tracelens:ratelimit:ai_run:ws-1"
    );
  });
});
