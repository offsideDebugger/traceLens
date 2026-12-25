CREATE TYPE "upload_status" AS ENUM('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TABLE "investigation_uploads" (
	"id" uuid PRIMARY KEY,
	"investigation_id" uuid NOT NULL,
	"status" "upload_status" DEFAULT 'PENDING'::"upload_status" NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"filename" varchar(500) NOT NULL,
	"storage_key" text,
	"total_events" integer DEFAULT 0 NOT NULL,
	"malformed_lines" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "investigation_uploads_active_completed_chk" CHECK (not "is_active" or "status" = 'COMPLETED')
);
--> statement-breakpoint
ALTER TABLE "log_events" ADD COLUMN "upload_id" uuid;--> statement-breakpoint
INSERT INTO "investigation_uploads" (
	"id",
	"investigation_id",
	"status",
	"is_active",
	"filename",
	"storage_key",
	"total_events",
	"malformed_lines",
	"error_message",
	"created_at",
	"started_at",
	"finished_at"
)
SELECT
	gen_random_uuid(),
	i."id",
	CASE
		WHEN i."status" = 'COMPLETED' THEN 'COMPLETED'::"upload_status"
		ELSE 'FAILED'::"upload_status"
	END,
	i."status" = 'COMPLETED',
	COALESCE(i."filename", 'legacy-upload.jsonl'),
	NULL,
	CASE WHEN i."status" = 'COMPLETED' THEN i."total_events" ELSE 0 END,
	CASE WHEN i."status" = 'COMPLETED' THEN i."malformed_lines" ELSE 0 END,
	CASE
		WHEN i."status" = 'FAILED' THEN i."error_message"
		WHEN i."status" = 'PROCESSING' THEN 'Processing was interrupted by an upgrade. Please upload the file again.'
		ELSE NULL
	END,
	i."created_at",
	i."created_at",
	CASE WHEN i."status" IN ('COMPLETED', 'FAILED', 'PROCESSING') THEN now() ELSE NULL END
FROM "investigations" i
WHERE i."status" IN ('COMPLETED', 'FAILED', 'PROCESSING');--> statement-breakpoint
UPDATE "log_events" le
SET "upload_id" = u."id"
FROM "investigation_uploads" u
WHERE u."investigation_id" = le."investigation_id"
	AND u."is_active" = true;--> statement-breakpoint
DELETE FROM "log_events" WHERE "upload_id" IS NULL;--> statement-breakpoint
ALTER TABLE "log_events" ALTER COLUMN "upload_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "log_events" DROP CONSTRAINT "log_events_investigation_id_investigations_id_fkey";--> statement-breakpoint
DROP INDEX "log_events_investigation_idx";--> statement-breakpoint
DROP INDEX "log_events_investigation_timestamp_idx";--> statement-breakpoint
DROP INDEX "investigations_status_idx";--> statement-breakpoint
ALTER TABLE "log_events" DROP COLUMN "investigation_id";--> statement-breakpoint
ALTER TABLE "investigations" DROP COLUMN "status";--> statement-breakpoint
ALTER TABLE "investigations" DROP COLUMN "filename";--> statement-breakpoint
ALTER TABLE "investigations" DROP COLUMN "total_events";--> statement-breakpoint
ALTER TABLE "investigations" DROP COLUMN "malformed_lines";--> statement-breakpoint
ALTER TABLE "investigations" DROP COLUMN "error_message";--> statement-breakpoint
CREATE UNIQUE INDEX "investigation_uploads_one_in_progress_uidx" ON "investigation_uploads" ("investigation_id") WHERE "status" in ('PENDING', 'PROCESSING');--> statement-breakpoint
CREATE UNIQUE INDEX "investigation_uploads_one_active_uidx" ON "investigation_uploads" ("investigation_id") WHERE "is_active";--> statement-breakpoint
CREATE INDEX "investigation_uploads_latest_idx" ON "investigation_uploads" ("investigation_id","created_at");--> statement-breakpoint
CREATE INDEX "log_events_upload_timestamp_idx" ON "log_events" ("upload_id","timestamp");--> statement-breakpoint
ALTER TABLE "investigation_uploads" ADD CONSTRAINT "investigation_uploads_investigation_id_investigations_id_fkey" FOREIGN KEY ("investigation_id") REFERENCES "investigations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "log_events" ADD CONSTRAINT "log_events_upload_id_investigation_uploads_id_fkey" FOREIGN KEY ("upload_id") REFERENCES "investigation_uploads"("id") ON DELETE CASCADE;--> statement-breakpoint
DROP TYPE "investigation_status";
