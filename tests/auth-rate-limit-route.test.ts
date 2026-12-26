import { afterAll, describe, expect, test } from "bun:test";

const env = process.env as Record<string, string | undefined>;
const previousRedisUrl = env.REDIS_URL;
env.REDIS_URL = "redis://127.0.0.1:1";

const rateLimit = await import("@/lib/rate-limit");
await rateLimit.closeRateLimitRedis();
const loginRoute = await import("@/app/api/auth/login/route");
const registerRoute = await import("@/app/api/auth/register/route");

afterAll(async () => {
  await rateLimit.closeRateLimitRedis();
  if (previousRedisUrl === undefined) {
    delete env.REDIS_URL;
  } else {
    env.REDIS_URL = previousRedisUrl;
  }
});

describe("auth routes when Redis rate limiting is unavailable", () => {
  test("login returns a controlled 503 before checking credentials", async () => {
    const response = await loginRoute.POST(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost",
        },
        body: JSON.stringify({
          email: "nobody@example.test",
          password: "a password",
        }),
      })
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect((await response.json()).error.code).toBe("RATE_LIMIT_UNAVAILABLE");
  });

  test("registration returns a controlled 503 before creating an account", async () => {
    const response = await registerRoute.POST(
      new Request("http://localhost/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://localhost",
        },
        body: JSON.stringify({
          email: "rate-limited@example.test",
          password: "a sufficiently strong test password",
        }),
      })
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect((await response.json()).error.code).toBe("RATE_LIMIT_UNAVAILABLE");
  });
});
