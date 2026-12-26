import { describe, expect, test } from "bun:test";
import { register } from "@/instrumentation";

describe("production runtime configuration", () => {
  test("requires database, Redis, canonical HTTPS origin, and absolute upload path", () => {
    const env = process.env as Record<string, string | undefined>;
    const original = {
      nodeEnv: env.NODE_ENV,
      databaseUrl: env.DATABASE_URL,
      redisUrl: env.REDIS_URL,
      appOrigin: env.APP_ORIGIN,
      uploadDir: env.UPLOAD_DIR,
    };
    env.NODE_ENV = "production";
    delete env.DATABASE_URL;
    delete env.REDIS_URL;
    delete env.APP_ORIGIN;
    delete env.UPLOAD_DIR;

    try {
      expect(() => register()).toThrow(
        "Missing required production environment variables"
      );

      env.DATABASE_URL = "postgresql://user:pass@db:5432/app";
      env.REDIS_URL = "redis://redis:6379";
      env.APP_ORIGIN = "https://tracelens.example.test";
      env.UPLOAD_DIR = "/app/.uploads";
      expect(() => register()).not.toThrow();

      env.APP_ORIGIN = "http://tracelens.example.test";
      expect(() => register()).toThrow("canonical HTTPS origin");
      env.APP_ORIGIN = "https://tracelens.example.test";
      env.UPLOAD_DIR = ".uploads";
      expect(() => register()).toThrow("absolute path");
    } finally {
      const restore = (key: string, value: string | undefined) => {
        if (value === undefined) {
          delete env[key];
        } else {
          env[key] = value;
        }
      };
      restore("NODE_ENV", original.nodeEnv);
      restore("DATABASE_URL", original.databaseUrl);
      restore("REDIS_URL", original.redisUrl);
      restore("APP_ORIGIN", original.appOrigin);
      restore("UPLOAD_DIR", original.uploadDir);
    }
  });
});
