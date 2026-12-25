import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AttachmentState } from "../../domain/attachments.js";
import type { Reference } from "../../domain/observation.js";

export const messages = pgTable(
  "messages",
  {
    id: text().primaryKey(),
    generation: uuid("generation").notNull().defaultRandom(),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    author: text().notNull(),
    avatar: text(),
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
    inheritContent: boolean("inherit_content").notNull().default(false),
    inheritFiles: boolean("inherit_files").notNull().default(false),
    at: timestamp("version_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.id, t.revision] })],
);
export const indexes = pgTable(
  "search_indexes",
  {
    name: text().primaryKey(),
    state: text().$type<"active" | "building" | "failed" | "retired">().notNull(),
    cursor: text(),
    scanned: boolean().notNull().default(false),
    initialized: boolean().notNull().default(false),
    removeAfter: timestamp("remove_after", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("search_one_per_role").on(t.state).where(sql`${t.state} in ('active','building')`),
  ],
);
export const outbox = pgTable(
  "search_outbox",
  {
    sequence: bigserial({ mode: "bigint" }).primaryKey(),
    id: text("message_id").notNull(),
    attempts: integer().notNull().default(0),
    next: timestamp("next_attempt", { withTimezone: true }).notNull().defaultNow(),
    lastFailure: text("last_failure").$type<"read" | "project" | "write">(),
  },
  (t) => [index("search_outbox_ready").on(t.next, t.sequence)],
);
export const blocked = pgTable(
  "blocked_messages",
  {
    guildId: text("guild_id").notNull(),
    id: text("message_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.id] })],
);
export const policy = pgTable("attachment_policy", {
  id: integer().primaryKey(),
  maxBytes: bigint("max_bytes", { mode: "number" }),
  excludedExtensions: text("excluded_extensions").array().notNull(),
});

export const files = pgTable(
  "attachments",
  {
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    id: text().notNull(),
    name: text().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    status: text().$type<AttachmentState>().notNull(),
    key: uuid("storage_key"),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.id] }), index("file_state").on(t.status)],
);
export const links = pgTable(
  "revision_attachments",
  {
    messageId: text("message_id").notNull(),
    revision: integer().notNull(),
    fileId: text("attachment_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.revision, t.fileId] }),
    foreignKey({
      columns: [t.messageId, t.revision],
      foreignColumns: [revisions.id, revisions.revision],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.messageId, t.fileId],
      foreignColumns: [files.messageId, files.id],
    }).onDelete("cascade"),
  ],
);
export const cleanup = pgTable(
  "attachment_cleanup",
  {
    key: uuid("storage_key").primaryKey(),
    writing: boolean().notNull().default(false),
    attempts: integer().notNull().default(0),
    next: timestamp("next_attempt", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("cleanup_due").on(t.next)],
);
// A single row counting erased posts, never their IDs. Exports poll it to notice an erasure.
export const erasures = pgTable("message_erasures", {
  id: integer().primaryKey(),
  count: bigint({ mode: "bigint" }).notNull(),
});
