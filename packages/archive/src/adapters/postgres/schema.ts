import {
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import type { Reference } from "../../domain/observation.js";

export const messages = pgTable(
  "messages",
  {
    id: text().primaryKey(),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    author: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    reference: jsonb().$type<Reference>(),
    current: integer("current_revision").notNull().default(1),
  },
  (t) => [index("timeline").on(t.guildId, t.channelId, t.createdAt, t.id)],
);
export const revisions = pgTable(
  "message_revisions",
  {
    id: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    revision: integer().notNull(),
    content: text().notNull(),
    at: timestamp("version_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.revision] })],
);
export const outbox = pgTable("search_outbox", {
  sequence: bigserial({ mode: "bigint" }).primaryKey(),
  id: text("message_id").notNull(),
  attempts: integer().notNull().default(0),
  next: timestamp("next_attempt", { withTimezone: true }).notNull().defaultNow(),
});
export const blocked = pgTable(
  "blocked_messages",
  {
    guildId: text("guild_id").notNull(),
    id: text("message_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.id] })],
);
