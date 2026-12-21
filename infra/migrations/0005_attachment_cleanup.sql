CREATE TABLE "attachment_cleanup" (
	"storage_key" uuid PRIMARY KEY NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "cleanup_due" ON "attachment_cleanup" USING btree ("next_attempt");