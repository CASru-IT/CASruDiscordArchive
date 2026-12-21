import { readFileSync } from "node:fs";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export type Database = PostgresJsDatabase;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function connect() {
  const sql = postgres({
    host: "db",
    database: "archive",
    username: "archive",
    password: readFileSync("/run/secrets/db_password", "utf8").trim(),
    max: 8,
    onnotice: () => {},
  });
  return { sql, db: drizzle(sql) as Database };
}
