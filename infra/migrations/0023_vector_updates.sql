CREATE TABLE "vector_updates" (
	"guild_id" text NOT NULL,
	"channel_id" text PRIMARY KEY NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"next_scan" timestamp with time zone DEFAULT now() NOT NULL,
	"state" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reason" text,
	"token" uuid,
	"expires" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "input_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
CREATE INDEX "vector_scan" ON "vector_updates" USING btree ("next_scan");