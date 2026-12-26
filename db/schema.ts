
import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  jsonb,
  boolean,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ─── Enums ─────────────────────────────────────

export const uploadStatusEnum = pgEnum("upload_status", [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
]);

export const logLevelEnum = pgEnum("log_level", [
  "TRACE",
  "DEBUG",
  "INFO",
  "WARN",
  "ERROR",
  "FATAL",
]);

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

    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("investigations_workspace_idx").on(
      table.workspaceId,
      table.createdAt
    ),
    index("investigations_created_at_idx").on(table.createdAt),
  ]
);

// ─── Investigation Uploads ──────────────────────

export const investigationUploads = pgTable(
  "investigation_uploads",
  {
    id: uuid("id").primaryKey(),

    investigationId: uuid("investigation_id")
      .references(() => investigations.id, { onDelete: "cascade" })
      .notNull(),

    status: uploadStatusEnum("status").default("PENDING").notNull(),

    // Exactly one completed upload is the active/visible event snapshot.
    isActive: boolean("is_active").default(false).notNull(),

    filename: varchar("filename", { length: 500 }).notNull(),

    // Nullable only for terminal rows backfilled from pre-generation data.
    storageKey: text("storage_key"),

    totalEvents: integer("total_events").default(0).notNull(),

    malformedLines: integer("malformed_lines").default(0).notNull(),

    errorMessage: text("error_message"),

    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),

    startedAt: timestamp("started_at", { withTimezone: true }),

    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("investigation_uploads_one_in_progress_uidx")
      .on(table.investigationId)
      .where(sql`${table.status} in ('PENDING', 'PROCESSING')`),
    uniqueIndex("investigation_uploads_one_active_uidx")
      .on(table.investigationId)
      .where(sql`${table.isActive}`),
    index("investigation_uploads_latest_idx").on(
      table.investigationId,
      table.createdAt
    ),
    check(
      "investigation_uploads_active_completed_chk",
      sql`not ${table.isActive} or ${table.status} = 'COMPLETED'`
    ),
  ]
);

// ─── Log Events ─────────────────────────────────

export const logEvents = pgTable(
  "log_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    uploadId: uuid("upload_id")
      .references(() => investigationUploads.id, { onDelete: "cascade" })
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
    index("log_events_timestamp_idx").on(table.timestamp),
    index("log_events_level_idx").on(table.level),
    index("log_events_fingerprint_idx").on(table.fingerprint),
    index("log_events_upload_timestamp_idx").on(
      table.uploadId,
      table.timestamp
    ),
    index("log_events_upload_level_timestamp_idx").on(
      table.uploadId,
      table.level,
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
        confidence?: number | "low" | "medium" | "high";
        evidence?: string[];
      }[]>()
      .default([])
      .notNull(),

    findings: jsonb("findings")
      .$type<{ statement: string; supportingEventIds: string[] }[]>()
      .default([])
      .notNull(),

    // Evidence IDs actually cited by the validated model response.
    supportingEventIds: jsonb("supporting_event_ids")
      .$type<string[]>()
      .default([])
      .notNull(),

    // Bounded evidence set selected for the run (used for reproducibility).
    evidenceEventIds: jsonb("evidence_event_ids")
      .$type<string[]>()
      .default([])
      .notNull(),

    confidence: varchar("confidence", { length: 16 }),

    uncertainty: text("uncertainty"),

    missingInformation: jsonb("missing_information")
      .$type<string[]>()
      .default([])
      .notNull(),

    recommendedNextSteps: jsonb("recommended_next_steps")
      .$type<string[]>()
      .default([])
      .notNull(),

    errorMessage: text("error_message"),

    finishedAt: timestamp("finished_at", {
      withTimezone: true,
    }),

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
