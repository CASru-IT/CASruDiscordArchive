CREATE TABLE "custom_emojis" (
	"id" text PRIMARY KEY NOT NULL,
	"animated" boolean NOT NULL,
	"status" text NOT NULL,
	"storage_key" uuid
);
--> statement-breakpoint
CREATE TABLE "reaction_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"emoji_key" text NOT NULL,
	"emoji_id" text,
	"name" text NOT NULL,
	"animated" boolean DEFAULT false NOT NULL,
	"user_id" text,
	"burst" boolean NOT NULL,
	"action" text NOT NULL,
	"source" text NOT NULL,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reaction_sync" (
	"message_id" text NOT NULL,
	"emoji_key" text NOT NULL,
	"burst" boolean DEFAULT false NOT NULL,
	CONSTRAINT "reaction_sync_message_id_emoji_key_pk" PRIMARY KEY("message_id","emoji_key")
);
--> statement-breakpoint
CREATE TABLE "reaction_users" (
	"message_id" text NOT NULL,
	"emoji_key" text NOT NULL,
	"user_id" text NOT NULL,
	"burst" boolean NOT NULL,
	CONSTRAINT "reaction_users_message_id_emoji_key_user_id_burst_pk" PRIMARY KEY("message_id","emoji_key","user_id","burst")
);
--> statement-breakpoint
CREATE TABLE "message_reactions" (
	"message_id" text NOT NULL,
	"emoji_key" text NOT NULL,
	"emoji_id" text,
	"name" text NOT NULL,
	"animated" boolean DEFAULT false NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"sequence" bigserial NOT NULL,
	CONSTRAINT "message_reactions_message_id_emoji_key_pk" PRIMARY KEY("message_id","emoji_key")
);
--> statement-breakpoint
CREATE TABLE "discord_users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text
);
--> statement-breakpoint
ALTER TABLE "backup_job_targets" ADD COLUMN "page_end" text;--> statement-breakpoint
ALTER TABLE "reaction_events" ADD CONSTRAINT "reaction_events_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reaction_sync" ADD CONSTRAINT "reaction_sync_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reaction_users" ADD CONSTRAINT "reaction_users_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reaction_history" ON "reaction_events" USING btree ("message_id","id");--> statement-breakpoint
CREATE INDEX "reaction_history_user" ON "reaction_events" USING btree ("user_id");