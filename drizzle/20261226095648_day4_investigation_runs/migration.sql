ALTER TABLE "investigation_runs" ADD COLUMN "findings" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "supporting_event_ids" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "evidence_event_ids" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "confidence" varchar(16);--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "uncertainty" text;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "missing_information" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "recommended_next_steps" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "error_message" text;--> statement-breakpoint
ALTER TABLE "investigation_runs" ADD COLUMN "finished_at" timestamp with time zone;