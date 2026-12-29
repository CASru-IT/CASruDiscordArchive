import { readFileSync } from "node:fs";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export type SqlClient = ReturnType<typeof postgres>;
export type Database = PostgresJsDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// The driver waits up to 20 seconds by default and rejects queries meanwhile, even after recovery.
const backoff = (retries: number) => (0.5 + Math.random() / 2) * Math.min(3 ** retries / 100, 1);

export function connect() {
  const sql = postgres({
    host: "db",
    database: "archive",
    username: "archive",
    password: readFileSync("/run/secrets/db_password", "utf8").trim(),
    max: 8,
    backoff,
    onnotice: () => {},
  });
  return { sql, db: drizzle(sql) as Database };
}
export { credentialStore } from "./access.js";
export { modelSecret, modelStore } from "./model-store.js";
