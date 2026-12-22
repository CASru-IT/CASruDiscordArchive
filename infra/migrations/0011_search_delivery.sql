ALTER TABLE "search_outbox" ADD COLUMN "last_failure" text;--> statement-breakpoint
CREATE INDEX "search_outbox_ready" ON "search_outbox" USING btree ("next_attempt","sequence");