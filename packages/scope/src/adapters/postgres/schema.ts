import {
  boolean,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { CapturePlace, Guild, Node, Rule } from "../../domain/selection.js";
export const guilds = pgTable("guilds", {
  icon: text(),
  id: text().primaryKey(),
  name: text().notNull(),
  source: text().$type<NonNullable<Guild["source"]>>().notNull().default("available"),
  enabledSince: timestamp("enabled_since", { withTimezone: true }),
});
export const channels = pgTable(
  "channels",
  {
    guildId: text("guild_id")
      .notNull()
      .references(() => guilds.id),
    id: text().notNull(),
    name: text().notNull(),
    parentId: text("parent_id"),
    kind: text().$type<Node["kind"]>().notNull(),
    removed: boolean().notNull().default(false),
    position: integer(),
    accessible: boolean().notNull(),
    since: timestamp("included_since", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.guildId, t.id] })],
);
export const rules = pgTable(
  "scope_rules",
  {
    guildId: text("guild_id").notNull(),
    id: text().notNull(),
    rule: text().$type<Exclude<Rule, "inherit">>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.guildId, t.id] }),
    foreignKey({ columns: [t.guildId, t.id], foreignColumns: [channels.guildId, channels.id] }),
  ],
);

export const checkpoints = pgTable("capture_checkpoints", {
  id: text().primaryKey(),
  at: timestamp({ withTimezone: true }).notNull(),
  places: jsonb().$type<CapturePlace[]>().notNull(),
});
export const gaps = pgTable("capture_gaps", {
  id: uuid().primaryKey().defaultRandom(),
  from: timestamp("started_at", { withTimezone: true }).notNull(),
  to: timestamp("recovered_at", { withTimezone: true }).notNull(),
  places: jsonb().$type<CapturePlace[]>().notNull(),
});
