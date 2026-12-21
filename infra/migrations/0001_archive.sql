CREATE TABLE "blocked_messages" (
	"guild_id" text NOT NULL,
	"message_id" text NOT NULL,
	CONSTRAINT "blocked_messages_guild_id_message_id_pk" PRIMARY KEY("guild_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" text PRIMARY KEY NOT NULL,
	"guild_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"author" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"reference" jsonb,
	"current_revision" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "search_outbox" (
	"sequence" bigserial PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_revisions" (
	"message_id" text NOT NULL,
	"revision" integer NOT NULL,
	"content" text NOT NULL,
	"version_at" timestamp with time zone NOT NULL,
	CONSTRAINT "message_revisions_message_id_revision_pk" PRIMARY KEY("message_id","revision")
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"guild_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"parent_id" text,
	"kind" text NOT NULL,
	"accessible" boolean NOT NULL,
	"included_since" timestamp with time zone,
	CONSTRAINT "channels_guild_id_id_pk" PRIMARY KEY("guild_id","id")
);
--> statement-breakpoint
CREATE TABLE "guilds" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"enabled_since" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scope_rules" (
	"guild_id" text NOT NULL,
	"id" text NOT NULL,
	"rule" text NOT NULL,
	CONSTRAINT "scope_rules_guild_id_id_pk" PRIMARY KEY("guild_id","id")
);
--> statement-breakpoint
ALTER TABLE "message_revisions" ADD CONSTRAINT "message_revisions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_guild_id_guilds_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guilds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_rules" ADD CONSTRAINT "scope_rules_guild_id_id_channels_guild_id_id_fk" FOREIGN KEY ("guild_id","id") REFERENCES "public"."channels"("guild_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "timeline" ON "messages" USING btree ("guild_id","channel_id","created_at","id");