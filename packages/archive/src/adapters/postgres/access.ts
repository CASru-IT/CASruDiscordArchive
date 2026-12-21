import type { Database, Transaction } from "@casru/db";
import { and, eq, notExists, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { blocked, messages } from "./schema.js";

export function lock(tx: Transaction, id: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${id}, 0))`);
}
export function allowed(
  db: Database | Transaction,
  record: { id: AnyPgColumn; guildId: AnyPgColumn } = messages,
) {
  return notExists(
    db
      .select()
      .from(blocked)
      .where(and(eq(blocked.id, record.id), eq(blocked.guildId, record.guildId))),
  );
}
export function visible(db: Database | Transaction, guildId: string, channelId: string) {
  return and(eq(messages.guildId, guildId), eq(messages.channelId, channelId), allowed(db));
}
