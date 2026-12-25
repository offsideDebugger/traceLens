
import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ─── Enums ─────────────────────────────────────

export const investigationStatusEnum = pgEnum(
  "investigation_status",
  ["PENDING", "PROCESSING", "COMPLETED", "FAILED"]
);

export const logLevelEnum = pgEnum(
  "log_level",
  ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"]
);

export const runStatusEnum = pgEnum(
  "run_status",
  ["PENDING", "PROCESSING", "COMPLETED", "FAILED"]
);

// ─── Investigation ─────────────────────────────

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),

  createdAt: timestamp("created_at", {
    withTimezone: true,
  }).defaultNow().notNull(),
});

export const investigations = pgTable(
  "investigations",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    workspaceId: uuid("workspace_id")
        .notNull()
        .references(() => workspaces.id),

    name: varchar("name", { length: 255 }).notNull(),

    status: investigationStatusEnum("status")
      .default("PENDING")
      .notNull(),

    filename: varchar("filename", { length: 500 }),

    totalEvents: integer("total_events").default(0).notNull(),

    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("investigations_status_idx").on(table.status),
    index("investigations_created_at_idx").on(table.createdAt),
  ]
);

// ─── Log Events ─────────────────────────────────

export const logEvents = pgTable(
  "log_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    investigationId: uuid("investigation_id")
      .references(() => investigations.id, { onDelete: "cascade" })
      .notNull(),

    timestamp: timestamp("timestamp", {
      withTimezone: true,
    }).notNull(),

    level: logLevelEnum("level").notNull(),

    service: varchar("service", { length: 255 }),

    message: text("message").notNull(),

    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),

    fingerprint: varchar("fingerprint", { length: 64 }),
  },
  (table) => [
    index("log_events_investigation_idx").on(table.investigationId),
    index("log_events_timestamp_idx").on(table.timestamp),
    index("log_events_level_idx").on(table.level),
    index("log_events_fingerprint_idx").on(table.fingerprint),
    index("log_events_investigation_timestamp_idx").on(
      table.investigationId,
      table.timestamp
    ),
  ]
);

// ─── Error Groups ────────────────────────────────

export const errorGroups = pgTable(
  "error_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    investigationId: uuid("investigation_id")
      .references(() => investigations.id, { onDelete: "cascade" })
      .notNull(),

    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),

    title: varchar("title", { length: 500 }).notNull(),

    level: logLevelEnum("level").notNull(),

    count: integer("count").default(1).notNull(),

    firstSeen: timestamp("first_seen", {
      withTimezone: true,
    }).notNull(),

    lastSeen: timestamp("last_seen", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    uniqueIndex("error_groups_investigation_fingerprint_uidx").on(
      table.investigationId,
      table.fingerprint
    ),
    index("error_groups_investigation_idx").on(table.investigationId),
    index("error_groups_count_idx").on(table.count),
  ]
);

// ─── Investigation Runs ─────────────────────────

export const investigationRuns = pgTable(
  "investigation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    investigationId: uuid("investigation_id")
      .references(() => investigations.id, { onDelete: "cascade" })
      .notNull(),

    question: text("question").notNull(),

    status: runStatusEnum("status")
      .default("PENDING")
      .notNull(),

    summary: text("summary"),

    hypotheses: jsonb("hypotheses")
      .$type<{
        title: string;
        description: string;
        confidence?: number;
        evidence?: string[];
      }[]>()
      .default([])
      .notNull(),

    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("investigation_runs_investigation_idx").on(
      table.investigationId
    ),
    index("investigation_runs_created_at_idx").on(table.createdAt),
  ]
);
