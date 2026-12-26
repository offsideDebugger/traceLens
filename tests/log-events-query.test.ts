import { describe, expect, test } from "bun:test";
import { listLogEventsQuerySchema } from "@/lib/validation";

describe("log events query validation", () => {
  test("applies defaults", () => {
    const parsed = listLogEventsQuerySchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.page).toBe(1);
    expect(parsed.data.pageSize).toBe(25);
    expect(parsed.data.sort).toBe("newest");
    expect(parsed.data.level).toEqual([]);
    expect(parsed.data.search).toBeUndefined();
    expect(parsed.data.from).toBeUndefined();
    expect(parsed.data.to).toBeUndefined();
  });

  test("parses filters, normalizes levels, sort, and converts dates", () => {
    const parsed = listLogEventsQuerySchema.safeParse({
      page: "2",
      pageSize: "50",
      sort: "  SEVERITY ",
      level: "error, FATAL,error",
      search: "  payment timeout  ",
      from: "2024-01-15T10:00:00.000Z",
      to: "2024-01-15T11:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.page).toBe(2);
    expect(parsed.data.pageSize).toBe(50);
    expect(parsed.data.sort).toBe("severity");
    expect(parsed.data.level).toEqual(["ERROR", "FATAL"]);
    expect(parsed.data.search).toBe("payment timeout");
    expect(parsed.data.from?.toISOString()).toBe("2024-01-15T10:00:00.000Z");
    expect(parsed.data.to?.toISOString()).toBe("2024-01-15T11:00:00.000Z");
  });

  test("treats empty optional filters as absent", () => {
    const parsed = listLogEventsQuerySchema.safeParse({
      search: "   ",
      from: "",
      to: "",
      level: "",
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;

    expect(parsed.data.level).toEqual([]);
    expect(parsed.data.search).toBeUndefined();
    expect(parsed.data.from).toBeUndefined();
    expect(parsed.data.to).toBeUndefined();
  });

  test("rejects invalid pagination, levels, dates, unknown keys, and reversed ranges", () => {
    const invalidPayloads: Record<string, unknown>[] = [
      { page: "0" },
      { page: "-1" },
      { page: "abc" },
      { pageSize: "0" },
      { pageSize: "101" },
      { level: "VERBOSE" },
      { sort: "timestamp; drop table" },
      { sort: "unknown" },
      { search: "x".repeat(201) },
      { from: "not-a-date" },
      { unknown: "value" },
      { from: "2024-01-15T11:00:00.000Z", to: "2024-01-15T10:00:00.000Z" },
    ];

    for (const payload of invalidPayloads) {
      expect(listLogEventsQuerySchema.safeParse(payload).success).toBe(false);
    }
  });
});
