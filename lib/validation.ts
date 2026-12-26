import { z } from "zod";
import {
  DEFAULT_LOG_EVENTS_PAGE_SIZE,
  DEFAULT_LOG_EVENT_SORT,
  LOG_EVENT_SORT_VALUES,
  LOG_LEVEL_VALUES,
  MAX_LOG_EVENTS_PAGE_SIZE,
  MAX_LOG_EVENT_SEARCH_LENGTH,
} from "@/lib/log-events";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

const authEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(320, "Email must be at most 320 characters")
  .email("Enter a valid email address");

export const registerSchema = z
  .object({
    email: authEmailSchema,
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z
  .object({
    email: authEmailSchema,
    password: z
      .string()
      .min(1, "Password is required")
      .max(128, "Password must be at most 128 characters"),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;

export const createInvestigationSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Name is required")
      .max(255, "Name must be at most 255 characters"),
  })
  .strict();

export type CreateInvestigationInput = z.infer<
  typeof createInvestigationSchema
>;

export const investigationIdSchema = z.string().regex(UUID_PATTERN, "Invalid investigation id");

export const createInvestigationRunSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(3, "Question must be at least 3 characters")
      .max(1000, "Question must be at most 1000 characters"),
  })
  .strict();

export type CreateInvestigationRunInput = z.infer<
  typeof createInvestigationRunSchema
>;

function parseQueryInteger(value: unknown, defaultValue: number): unknown {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return value;
}

function queryIntegerParam(defaultValue: number, max: number) {
  return z.preprocess(
    (value) => parseQueryInteger(value, defaultValue),
    z.number().int().min(1).max(max).default(defaultValue)
  );
}

const logEventLevelParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === "") {
      return undefined;
    }
    const rawValues = Array.isArray(value) ? value : [value];
    return rawValues
      .flatMap((item) => String(item).split(","))
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean);
  },
  z
    .array(z.enum(LOG_LEVEL_VALUES))
    .max(LOG_LEVEL_VALUES.length)
    .optional()
    .transform((levels) => (levels ? [...new Set(levels)] : []))
);

const logEventSearchParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value !== "string") {
      return value;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  },
  z
    .string()
    .max(
      MAX_LOG_EVENT_SEARCH_LENGTH,
      `Search must be at most ${MAX_LOG_EVENT_SEARCH_LENGTH} characters`
    )
    .optional()
);

const logEventDateParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === "") {
      return undefined;
    }
    if (value instanceof Date) {
      return value;
    }
    if (typeof value !== "string") {
      return value;
    }
    const parsed = new Date(value.trim());
    return Number.isNaN(parsed.getTime()) ? value : parsed;
  },
  z.date().optional()
);

const logEventSortParamSchema = z.preprocess(
  (value) => {
    if (value === undefined || value === null || value === "") {
      return undefined;
    }
    return typeof value === "string" ? value.trim().toLowerCase() : value;
  },
  z.enum(LOG_EVENT_SORT_VALUES).optional().default(DEFAULT_LOG_EVENT_SORT)
);

export const listLogEventsQuerySchema = z
  .object({
    page: queryIntegerParam(1, 100000),
    pageSize: queryIntegerParam(
      DEFAULT_LOG_EVENTS_PAGE_SIZE,
      MAX_LOG_EVENTS_PAGE_SIZE
    ),
    level: logEventLevelParamSchema,
    search: logEventSearchParamSchema,
    from: logEventDateParamSchema,
    to: logEventDateParamSchema,
    sort: logEventSortParamSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.from &&
      value.to &&
      value.from.getTime() > value.to.getTime()
    ) {
      ctx.addIssue({
        code: "custom",
        message: "End time must be at or after start time",
        path: ["to"],
      });
    }
  });

export type ListLogEventsQuery = z.infer<typeof listLogEventsQuerySchema>;

export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}
