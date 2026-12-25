CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "investigations" ADD COLUMN "workspace_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "investigations" ADD COLUMN "malformed_lines" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "investigations" ADD COLUMN "error_message" text;--> statement-breakpoint
ALTER TABLE "investigations" ALTER COLUMN "filename" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "investigations_workspace_idx" ON "investigations" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "investigations" ADD CONSTRAINT "investigations_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");