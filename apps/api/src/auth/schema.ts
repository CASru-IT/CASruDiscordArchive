import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
export const sessions = pgTable("admin_sessions", {
  digest: text().primaryKey(),
  expires: timestamp("expires_at", { withTimezone: true }).notNull(),
});
