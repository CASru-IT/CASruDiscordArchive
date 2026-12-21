CREATE TABLE "attachments" (
	"message_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"size" bigint NOT NULL,
	"status" text NOT NULL,
	"storage_key" uuid,
	CONSTRAINT "attachments_message_id_id_pk" PRIMARY KEY("message_id","id")
);
--> statement-breakpoint
CREATE TABLE "revision_attachments" (
	"message_id" text NOT NULL,
	"revision" integer NOT NULL,
	"attachment_id" text NOT NULL,
	CONSTRAINT "revision_attachments_message_id_revision_attachment_id_pk" PRIMARY KEY("message_id","revision","attachment_id")
);
--> statement-breakpoint
CREATE TABLE "attachment_policy" (
	"id" integer PRIMARY KEY NOT NULL,
	"max_bytes" bigint,
	"excluded_extensions" text[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_revisions" ADD COLUMN "inherit_content" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message_revisions" ADD COLUMN "inherit_files" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_attachments" ADD CONSTRAINT "revision_attachments_message_id_revision_message_revisions_message_id_revision_fk" FOREIGN KEY ("message_id","revision") REFERENCES "public"."message_revisions"("message_id","revision") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_attachments" ADD CONSTRAINT "revision_attachments_message_id_attachment_id_attachments_message_id_id_fk" FOREIGN KEY ("message_id","attachment_id") REFERENCES "public"."attachments"("message_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "file_state" ON "attachments" USING btree ("status");