import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { Reason, TargetState } from "../../application/history.js";
import type { Selection } from "../../application/request.js";

export const jobs = pgTable(
  "backup_jobs",
  {
    id: uuid().primaryKey(),
    selection: jsonb().$type<Selection[]>().notNull(),
    limit: bigint("message_limit", { mode: "number" }),
    generation: bigint({ mode: "number" }).notNull().default(0),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "positive_message_limit",
      sql`${t.limit} is null or ${t.limit} between 1 and 9007199254740991`,
    ),
  ],
);

export const targets = pgTable(
  "backup_job_targets",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    before: text("before_id"),
    state: text().$type<TargetState>().notNull(),
    reason: text().$type<Reason>(),
    // Set once the pages are read, while the lists of reacting users are still being read.
    pageEnd: text("page_end").$type<"limit" | "end">(),
    scanned: bigint({ mode: "number" }).notNull().default(0),
    added: bigint({ mode: "number" }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.guildId, t.channelId] }),
    index("backup_queue").on(t.state, t.jobId),
    check("valid_progress", sql`${t.added} >= 0 and ${t.scanned} >= ${t.added}`),
  ],
);
