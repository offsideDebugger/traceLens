import { describe, expect, test } from "bun:test";
import {
  computeLogFingerprint,
  normalizeFingerprintInput,
} from "@/lib/error-fingerprint";

describe("error fingerprinting", () => {
  test("equivalent error messages with variable values share one fingerprint", () => {
    const messages = [
      "Payment failed for order 12345 at 2024-01-15T10:30:00Z",
      "Payment failed for order 98765 at 2025-12-01T22:10:05+02:00",
      "Payment failed for order 55555 at 2024-03-02",
    ];

    const fingerprints = messages.map((message) =>
      computeLogFingerprint({ level: "ERROR", message })
    );

    expect(new Set(fingerprints).size).toBe(1);
    expect(fingerprints[0]).toMatch(/^[0-9a-f]{64}$/);

    const prefixedIds = [
      computeLogFingerprint({
        level: "ERROR",
        message: "Failed to load session req-abc123de",
      }),
      computeLogFingerprint({
        level: "ERROR",
        message: "Failed to load session req-xyz98764",
      }),
    ];
    expect(prefixedIds[0]).toBe(prefixedIds[1]);
  });

  test("normalizes UUIDs, emails, URLs, IPs, hex ids and numeric values", () => {
    const base = computeLogFingerprint({
      level: "ERROR",
      message:
        "User user@example.com failed at 10.0.0.12 via https://api.example.com/orders/abc with id 550e8400-e29b-41d4-a716-446655440000 after 250ms (status 502)",
    });
    const variant = computeLogFingerprint({
      level: "ERROR",
      message:
        "User another.person+test@corp.io failed at 192.168.1.9 via https://staging.internal/users/xyz with id 123e4567-e89b-42d3-a456-426614174000 after 9999ms (status 500)",
    });

    expect(base).toBe(variant);
  });

  test("different errors produce different fingerprints", () => {
    const timeout = computeLogFingerprint({
      level: "ERROR",
      message: "Database connection timed out",
    });
    const denied = computeLogFingerprint({
      level: "ERROR",
      message: "Permission denied for resource",
    });
    const warning = computeLogFingerprint({
      level: "WARN",
      message: "Database connection timed out",
    });

    expect(timeout).not.toBe(denied);
    expect(timeout).not.toBe(warning);
  });

  test("uses stack trace when present and normalizes stack line numbers", () => {
    const stackA =
      "Error: boom\n    at handler (/app/src/orders.js:10:15)\n    at process (/app/src/server.js:44:9)";
    const stackB =
      "Error: boom\n    at handler (/app/src/orders.js:98:3)\n    at process (/app/src/server.js:12:7)";

    const withStackA = computeLogFingerprint({
      level: "ERROR",
      message: "Unhandled failure",
      metadata: { stack: stackA },
    });
    const withStackB = computeLogFingerprint({
      level: "ERROR",
      message: "Unhandled failure",
      metadata: { error: { stack: stackB } },
    });
    const withoutStack = computeLogFingerprint({
      level: "ERROR",
      message: "Unhandled failure",
    });

    expect(withStackA).toBe(withStackB);
    expect(withStackA).not.toBe(withoutStack);
  });

  test("handles missing, null and empty messages safely", () => {
    const missing = computeLogFingerprint({
      level: "ERROR",
      message: null,
    });
    const empty = computeLogFingerprint({
      level: "ERROR",
      message: "",
    });
    const whitespace = computeLogFingerprint({
      level: "ERROR",
      message: "   \n  ",
    });

    expect(missing).toBe(empty);
    expect(empty).toBe(whitespace);
    expect(missing).toMatch(/^[0-9a-f]{64}$/);
    expect(
      normalizeFingerprintInput({ level: "ERROR", message: undefined }).message
    ).toBe("<empty>");
  });

  test("treats inline multiline messages as message plus stack", () => {
    const inline = computeLogFingerprint({
      level: "ERROR",
      message: "Crash in worker\n    at run (/app/worker.js:5:2)\n    at main (/app/index.js:9:1)",
    });
    const metadata = computeLogFingerprint({
      level: "ERROR",
      message: "Crash in worker",
      metadata: {
        stack: "    at run (/app/worker.js:19:8)\n    at main (/app/index.js:11:4)",
      },
    });

    expect(inline).toBe(metadata);
  });
});
