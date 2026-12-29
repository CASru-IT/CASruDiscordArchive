CREATE TABLE "admin_access" (
  "singleton" boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  "revision" integer NOT NULL DEFAULT 0,
  "password_hash" text,
  "bot_id" text,
  "active" text,
  "candidate" text,
  "state" text NOT NULL DEFAULT 'empty'
);
--> statement-breakpoint
INSERT INTO "admin_access" DEFAULT VALUES;
