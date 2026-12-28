CREATE TABLE "vector_captions" (
	"message_id" text NOT NULL,
	"attachment_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"profile" text NOT NULL,
	"caption" text NOT NULL,
	CONSTRAINT "vector_captions_message_id_attachment_id_pk" PRIMARY KEY("message_id","attachment_id")
);
--> statement-breakpoint
CREATE TABLE "vector_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"signature" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"limit" bigint,
	"targets" jsonb NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"token" uuid,
	"expires" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "vector_units" ADD COLUMN "input_hash" text;--> statement-breakpoint
ALTER TABLE "vector_captions" ADD CONSTRAINT "vector_captions_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vector_queue" ON "vector_jobs" USING btree ("state","requested_at");