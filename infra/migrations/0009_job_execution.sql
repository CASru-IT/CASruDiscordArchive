ALTER TABLE "backup_jobs" ADD COLUMN "generation" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "backup_jobs" ADD COLUMN "lease_until" timestamp with time zone;