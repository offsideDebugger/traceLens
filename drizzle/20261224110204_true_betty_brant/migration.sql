CREATE TYPE "investigation_status" AS ENUM('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TYPE "log_level" AS ENUM('TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL');--> statement-breakpoint
CREATE TYPE "run_status" AS ENUM('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TABLE "error_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"investigation_id" uuid NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"title" varchar(500) NOT NULL,
	"level" "log_level" NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "investigation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"investigation_id" uuid NOT NULL,
	"question" text NOT NULL,
	"status" "run_status" DEFAULT 'PENDING'::"run_status" NOT NULL,
	"summary" text,
	"hypotheses" jsonb DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "investigations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"name" varchar(255) NOT NULL,
	"status" "investigation_status" DEFAULT 'PENDING'::"investigation_status" NOT NULL,
	"filename" varchar(500) NOT NULL,
	"total_events" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "log_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"investigation_id" uuid NOT NULL,
	"timestamp" timestamp with time zone NOT NULL,
	"level" "log_level" NOT NULL,
	"service" varchar(255),
	"message" text NOT NULL,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	"fingerprint" varchar(64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "error_groups_investigation_fingerprint_uidx" ON "error_groups" ("investigation_id","fingerprint");--> statement-breakpoint
CREATE INDEX "error_groups_investigation_idx" ON "error_groups" ("investigation_id");--> statement-breakpoint
CREATE INDEX "error_groups_count_idx" ON "error_groups" ("count");--> statement-breakpoint
CREATE INDEX "investigation_runs_investigation_idx" ON "investigation_runs" ("investigation_id");--> statement-breakpoint
CREATE INDEX "investigation_runs_created_at_idx" ON "investigation_runs" ("created_at");--> statement-breakpoint
CREATE INDEX "investigations_status_idx" ON "investigations" ("status");--> statement-breakpoint
CREATE INDEX "investigations_created_at_idx" ON "investigations" ("created_at");--> statement-breakpoint
CREATE INDEX "log_events_investigation_idx" ON "log_events" ("investigation_id");--> statement-breakpoint
CREATE INDEX "log_events_timestamp_idx" ON "log_events" ("timestamp");--> statement-breakpoint
CREATE INDEX "log_events_level_idx" ON "log_events" ("level");--> statement-breakpoint
CREATE INDEX "log_events_fingerprint_idx" ON "log_events" ("fingerprint");--> statement-breakpoint
CREATE INDEX "log_events_investigation_timestamp_idx" ON "log_events" ("investigation_id","timestamp");--> statement-breakpoint
ALTER TABLE "error_groups" ADD CONSTRAINT "error_groups_investigation_id_investigations_id_fkey" FOREIGN KEY ("investigation_id") REFERENCES "investigations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD CONSTRAINT "investigation_runs_investigation_id_investigations_id_fkey" FOREIGN KEY ("investigation_id") REFERENCES "investigations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "log_events" ADD CONSTRAINT "log_events_investigation_id_investigations_id_fkey" FOREIGN KEY ("investigation_id") REFERENCES "investigations"("id") ON DELETE CASCADE;