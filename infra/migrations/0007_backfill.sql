CREATE TABLE "backup_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"selection" jsonb NOT NULL,
	"message_limit" bigint,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "positive_message_limit" CHECK ("backup_jobs"."message_limit" is null or "backup_jobs"."message_limit" between 1 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "backup_job_targets" (
	"job_id" uuid NOT NULL,
	"guild_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"scanned" bigint DEFAULT 0 NOT NULL,
	"added" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "backup_job_targets_job_id_guild_id_channel_id_pk" PRIMARY KEY("job_id","guild_id","channel_id"),
	CONSTRAINT "valid_progress" CHECK ("backup_job_targets"."added" >= 0 and "backup_job_targets"."scanned" >= "backup_job_targets"."added")
);
--> statement-breakpoint
ALTER TABLE "backup_job_targets" ADD CONSTRAINT "backup_job_targets_job_id_backup_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."backup_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "backup_queue" ON "backup_job_targets" USING btree ("state","job_id");