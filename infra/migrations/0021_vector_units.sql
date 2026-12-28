CREATE TABLE "vector_refs" (
	"unit_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"message_id" text NOT NULL,
	"generation" uuid NOT NULL,
	"revision" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"role" text NOT NULL,
	"attachments" text[] NOT NULL,
	CONSTRAINT "vector_refs_unit_id_position_pk" PRIMARY KEY("unit_id","position")
);
--> statement-breakpoint
CREATE TABLE "vector_removals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"profile" text NOT NULL,
	"dimensions" integer NOT NULL,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vector_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"kind" text NOT NULL,
	"profile" text NOT NULL,
	"dimensions" integer NOT NULL,
	"caption" text,
	"caption_profile" text,
	"ready" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vector_refs" ADD CONSTRAINT "vector_refs_unit_id_vector_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."vector_units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vector_refs" ADD CONSTRAINT "vector_refs_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vector_by_message" ON "vector_refs" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "vector_by_attachment" ON "vector_refs" USING gin ("attachments");--> statement-breakpoint
CREATE INDEX "vector_retry" ON "vector_removals" USING btree ("next_attempt");--> statement-breakpoint
CREATE INDEX "vector_place" ON "vector_units" USING btree ("guild_id","channel_id","kind","profile");