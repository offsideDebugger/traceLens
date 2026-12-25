import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  NoValidLogEventsError,
  parseJsonlContent,
  parseJsonlFile,
  parseLogLine,
  type ParsedLogEvent,
  type LogLevel,
} from "@/lib/log-parser";

function line(value: unknown): string {
  return JSON.stringify(value);
}

async function expectNoValidEvents(
  promise: Promise<unknown>
): Promise<NoValidLogEventsError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(NoValidLogEventsError);
    return error as NoValidLogEventsError;
  }
  throw new Error("Expected NoValidLogEventsError");
}

describe("parseLogLine", () => {
  test("validates, normalises and preserves a full event", () => {
    const result = parseLogLine(
      line({
        timestamp: "2024-01-15T10:30:00+05:30",
        level: "warning",
        service: "api",
        message: "  Payment failed: card declined  ",
        requestId: "req-123",
        route: "/checkout",
        statusCode: "502",
        metadata: { region: "eu-west-1", attempt: 2 },
        userId: "u-42",
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.event.timestamp.toISOString()).toBe(
      "2024-01-15T05:00:00.000Z"
    );
    expect(result.event.level).toBe("WARN");
    expect(result.event.service).toBe("api");
    expect(result.event.message).toBe("  Payment failed: card declined  ");
    expect(result.event.metadata).toEqual({
      region: "eu-west-1",
      attempt: 2,
      requestId: "req-123",
      route: "/checkout",
      statusCode: 502,
      userId: "u-42",
    });
  });

  test("handles missing optional fields safely", () => {
    const result = parseLogLine(
      line({ timestamp: "2024-01-15T10:30:00Z", message: "hello" })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.event.level).toBe("INFO");
    expect(result.event.service).toBeNull();
    expect(result.event.metadata).toEqual({});
  });

  test("normalises timestamps from ISO, epoch seconds, epoch ms and fractional seconds", () => {
    const cases: Array<{ input: unknown; expected: string }> = [
      {
        input: "2024-01-15T10:30:00.123456Z",
        expected: "2024-01-15T10:30:00.123Z",
      },
      {
        input: "2024-01-15",
        expected: "2024-01-15T00:00:00.000Z",
      },
      {
        input: 1705312800,
        expected: new Date(1705312800 * 1000).toISOString(),
      },
      {
        input: 1705312800123,
        expected: new Date(1705312800123).toISOString(),
      },
      {
        input: "1705312800",
        expected: new Date(1705312800 * 1000).toISOString(),
      },
    ];

    for (const { input, expected } of cases) {
      const result = parseLogLine(
        line({ timestamp: input, level: "info", message: "ok" })
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.event.timestamp.toISOString()).toBe(expected);
      }
    }
  });

  test("rejects missing and invalid timestamps without substituting now", () => {
    const invalidTimestamps: unknown[] = [
      "not-a-date",
      "2024-02-30T10:00:00Z",
      "2024-13-01T00:00:00Z",
      "2024-01-15T25:00:00Z",
      "2024-01-15T10:60:00Z",
      "2024-01-15T10:30:60Z",
      "",
      null,
      {},
      [],
      true,
    ];

    for (const timestamp of invalidTimestamps) {
      const result = parseLogLine(
        line({ timestamp, level: "info", message: "bad time" })
      );
      expect(result.ok).toBe(false);
    }

    const missing = parseLogLine(line({ level: "info", message: "no time" }));
    expect(missing.ok).toBe(false);
  });

  test("normalises log levels and rejects unknown levels", () => {
    const cases: Array<[unknown, LogLevel]> = [
      ["WARNING", "WARN"],
      ["warning", "WARN"],
      ["err", "ERROR"],
      ["CRITICAL", "FATAL"],
      ["notice", "INFO"],
      ["verbose", "TRACE"],
      [40, "WARN"],
      [undefined, "INFO"],
    ];

    for (const [level, expected] of cases) {
      const result = parseLogLine(
        line({ timestamp: "2024-01-15T10:00:00Z", level, message: "test" })
      );
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.event.level).toBe(expected);
      }
    }

    const invalid = parseLogLine(
      line({
        timestamp: "2024-01-15T10:00:00Z",
        level: "LOUD",
        message: "test",
      })
    );
    expect(invalid.ok).toBe(false);
  });

  test("rejects malformed JSON, non-objects and events missing message", () => {
    expect(parseLogLine("{not json").ok).toBe(false);
    expect(parseLogLine("[]").ok).toBe(false);
    expect(parseLogLine('"string"').ok).toBe(false);
    expect(parseLogLine("null").ok).toBe(false);
    expect(
      parseLogLine(line({ timestamp: "2024-01-15T10:00:00Z", level: "info" }))
        .ok
    ).toBe(false);
  });
});

describe("JSONL content parsing", () => {
  test("skips malformed lines, counts them and preserves valid events", async () => {
    const content = [
      line({
        timestamp: "2024-01-15T10:00:00Z",
        level: "info",
        message: "first",
      }),
      "{broken json",
      "",
      line({
        timestamp: "2024-01-15T10:00:01Z",
        level: "error",
        message: "second",
        metadata: { code: "E_FAIL" },
      }),
      line({ timestamp: "bad", level: "info", message: "bad timestamp" }),
      line({ timestamp: "2024-01-15T10:00:02Z", level: "info" }),
      "   ",
    ].join("\n");

    const { events, stats } = await parseJsonlContent(content);

    expect(events.map((event) => event.message)).toEqual(["first", "second"]);
    expect(stats).toEqual({
      totalLines: 5,
      validEvents: 2,
      malformedLines: 3,
      skippedBlankLines: 2,
    });
  });

  test("rejects empty and whitespace-only content", async () => {
    const emptyError = await expectNoValidEvents(parseJsonlContent(""));
    expect(emptyError.stats.validEvents).toBe(0);

    const whitespaceError = await expectNoValidEvents(
      parseJsonlContent("\n \n\t\n")
    );
    expect(whitespaceError.stats.validEvents).toBe(0);
  });

  test("rejects content where every line is malformed", async () => {
    const error = await expectNoValidEvents(
      parseJsonlContent(`${line({ message: "no timestamp" })}\nnot json`)
    );
    expect(error.stats.malformedLines).toBe(2);
    expect(error.stats.validEvents).toBe(0);
  });
});

describe("JSONL file parsing", () => {
  test("streams a file in batches and reports malformed lines", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tracelens-parser-"));
    const filePath = path.join(dir, "events.jsonl");

    const lines = [
      ...Array.from({ length: 5 }, (_, index) =>
        line({
          timestamp: `2024-01-15T10:00:0${index}Z`,
          level: "info",
          message: `event-${index + 1}`,
        })
      ),
      "{malformed",
    ];

    try {
      await writeFile(filePath, `${lines.join("\n")}\n`, "utf8");

      const batchSizes: number[] = [];
      const received: ParsedLogEvent[] = [];

      const stats = await parseJsonlFile(filePath, {
        batchSize: 2,
        onBatch: (events) => {
          batchSizes.push(events.length);
          received.push(...events);
        },
      });

      expect(stats.validEvents).toBe(5);
      expect(stats.malformedLines).toBe(1);
      expect(batchSizes).toEqual([2, 2, 1]);
      expect(received.map((event) => event.message)).toEqual([
        "event-1",
        "event-2",
        "event-3",
        "event-4",
        "event-5",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects an empty file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tracelens-parser-"));
    const filePath = path.join(dir, "empty.jsonl");

    try {
      await writeFile(filePath, "", "utf8");
      await expectNoValidEvents(
        parseJsonlFile(filePath, { onBatch: () => undefined })
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
