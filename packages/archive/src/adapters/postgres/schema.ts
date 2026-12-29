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
    inputAt: timestamp("input_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    author: text().notNull(),
    avatar: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    reference: jsonb().$type<Reference>(),
    current: integer("current_revision").notNull().default(1),
    extra: jsonb().$type<Record<string, unknown>>(),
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

const owner = () =>
  text("message_id")
    .notNull()
    .references(() => messages.id, { onDelete: "cascade" });
const emojiColumns = {
  emojiKey: text("emoji_key").notNull(),
  emojiId: text("emoji_id"),
  name: text().notNull(),
  animated: boolean().notNull().default(false),
};
export const reactions = pgTable(
  "message_reactions",
  {
    messageId: owner(),
    ...emojiColumns,
    count: integer().notNull().default(0),
    sequence: bigserial({ mode: "bigint" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.emojiKey] })],
);
export const reactionUsers = pgTable(
  "reaction_users",
  {
    messageId: owner(),
    emojiKey: text("emoji_key").notNull(),
    userId: text("user_id").notNull(),
    burst: boolean().notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.emojiKey, t.userId, t.burst] })],
);
// Append only. A null user means reactions whose owners were never listed.
export const reactionEvents = pgTable(
  "reaction_events",
  {
    id: bigserial({ mode: "bigint" }).primaryKey(),
    messageId: owner(),
    ...emojiColumns,
    userId: text("user_id"),
    burst: boolean().notNull(),
    action: text().$type<"add" | "remove">().notNull(),
    source: text().$type<"live" | "sync">().notNull(),
    at: timestamp("observed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("reaction_history").on(t.messageId, t.id),
    index("reaction_history_user").on(t.userId),
  ],
);
export const reactionSync = pgTable(
  "reaction_sync",
  {
    messageId: owner(),
    emojiKey: text("emoji_key").notNull(),
    burst: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.emojiKey] })],
);
export const users = pgTable("discord_users", { id: text().primaryKey(), name: text() });
export const emojis = pgTable("custom_emojis", {
  id: text().primaryKey(),
  animated: boolean().notNull(),
  status: text().$type<"pending" | "saved" | "failed">().notNull(),
  key: uuid("storage_key"),
});

export const vectorUnits = pgTable(
  "vector_units",
  {
    id: uuid().primaryKey().defaultRandom(),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    kind: text().$type<"conversation" | "image">().notNull(),
    profile: text().notNull(),
    dimensions: integer().notNull(),
    caption: text(),
    captionProfile: text("caption_profile"),
    inputHash: text("input_hash"),
    ready: boolean().notNull().default(false),
  },
  (t) => [index("vector_place").on(t.guildId, t.channelId, t.kind, t.profile)],
);

export const vectorRefs = pgTable(
  "vector_refs",
  {
    unitId: uuid("unit_id")
      .notNull()
      .references(() => vectorUnits.id, { onDelete: "cascade" }),
    position: integer().notNull(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    generation: uuid().notNull(),
    revision: integer().notNull(),
    fingerprint: text().notNull(),
    role: text().$type<"primary" | "reply" | "image">().notNull(),
    attachments: text().array().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.unitId, t.position] }),
    index("vector_by_message").on(t.messageId),
    index("vector_by_attachment").using("gin", t.attachments),
  ],
);

export const vectorRemovals = pgTable(
  "vector_removals",
  {
    id: uuid().primaryKey(),
    kind: text().$type<"conversation" | "image">().notNull(),
    profile: text().notNull(),
    dimensions: integer().notNull(),
    next: timestamp("next_attempt", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("vector_retry").on(t.next)],
);

export type BuildTarget = {
  auto?: import("../../application/vector-updates.js").AutoScan;
  guildId: string;
  channelId: string;
  upper: string;
  selected?: string[];
  done: boolean;
  generated: number;
  missing: number;
  reasons: string[];
};
export const vectorUpdates = pgTable(
  "vector_updates",
  {
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").primaryKey(),
    enabledAt: timestamp("enabled_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    next: timestamp("next_scan", { withTimezone: true }).notNull().defaultNow(),
    state: jsonb()
      .$type<import("../../application/vector-updates.js").AutoScan["units"]>()
      .notNull()
      .default([]),
    reason: text(),
    token: uuid(),
    expires: timestamp({ withTimezone: true }),
  },
  (t) => [index("vector_scan").on(t.next)],
);
export const vectorJobsTable = pgTable(
  "vector_jobs",
  {
    id: uuid().primaryKey(),
    signature: text().notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    limit: bigint({ mode: "number" }),
    targets: jsonb().$type<BuildTarget[]>().notNull(),
    state: text().$type<"queued" | "running" | "completed" | "partial" | "interrupted">().notNull(),
    reason: text(),
    token: uuid(),
    expires: timestamp({ withTimezone: true }),
  },
  (t) => [index("vector_queue").on(t.state, t.requestedAt)],
);

export const vectorCaptions = pgTable(
  "vector_captions",
  {
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    attachmentId: text("attachment_id").notNull(),
    fingerprint: text().notNull(),
    profile: text().notNull(),
    caption: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.attachmentId] })],
);

export const vectorPolicies = pgTable("vector_policies", {
  guildId: text("guild_id").primaryKey(),
  enabledSince: timestamp("enabled_since", { withTimezone: true }),
  overrides: jsonb("overrides").$type<Record<string, "include" | "exclude">>().notNull(),
});
