ALTER TABLE "channels" ADD COLUMN "removed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "guilds" ADD COLUMN "source" text DEFAULT 'available' NOT NULL;