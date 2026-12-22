CREATE TABLE "search_indexes" (
	"name" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"cursor" text,
	"scanned" boolean DEFAULT false NOT NULL,
	"initialized" boolean DEFAULT false NOT NULL,
	"remove_after" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "search_one_per_role" ON "search_indexes" USING btree ("state") WHERE "search_indexes"."state" in ('active','building');
--> statement-breakpoint
INSERT INTO search_indexes (name,state) VALUES ('posts-v1','active');
