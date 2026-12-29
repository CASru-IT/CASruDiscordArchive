CREATE TABLE "vector_policies" (
	"guild_id" text PRIMARY KEY NOT NULL,
	"enabled_since" timestamp with time zone,
	"overrides" jsonb NOT NULL
);
