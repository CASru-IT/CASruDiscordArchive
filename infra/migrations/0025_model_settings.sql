CREATE TABLE model_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision integer NOT NULL DEFAULT 0,
  sealed text NOT NULL DEFAULT ''
);
--> statement-breakpoint
INSERT INTO model_settings DEFAULT VALUES;
--> statement-breakpoint
CREATE TABLE model_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event jsonb NOT NULL
);
