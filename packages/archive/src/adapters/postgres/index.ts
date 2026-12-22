import type { Database, Transaction } from "@casru/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type StorePort, store } from "../../application/store.js";
import type { IncomingFile, Transfer } from "../../application/transfer.js";
import type { Observation } from "../../domain/observation.js";
import { allowed, lock, visible } from "./access.js";
import { readForIndex } from "./history.js";
import { blocked, indexes, messages, outbox, revisions } from "./schema.js";
import { appendVersion } from "./versions.js";

export { indexCatalog } from "./catalog.js";
export { erase, pendingRemovals, retryRemovals } from "./erase.js";
export {
  erasureGuard,
  exportMessageExists,
  listExportMessageIds,
  prepareExportGuard,
  readForExport,
} from "./export.js";
export { completeFiles, findFile, getPolicy, recoverFiles, setPolicy } from "./files.js";
export { history, readForIndex } from "./history.js";
export { claimIndex, completeIndex, retryIndex } from "./outbox.js";

type Input = Observation<IncomingFile>;

async function append(tx: Transaction, event: Input, manual: boolean, transfers: Transfer[]) {
  const { id, channelId, guildId } = event;
  const [saved] = await tx.select().from(messages).where(eq(messages.id, id));
  if (saved && (saved.channelId !== channelId || saved.guildId !== guildId)) return "skipped";
  if (!saved) {
    if (event.kind !== "create") return "skipped";
    await tx.insert(messages).values({
      id,
      channelId,
      guildId,
      author: event.author,
      reference: event.reference,
      createdAt: new Date(event.createdAt),
    });
  }
  if (event.kind === "delete") {
    if (saved?.deletedAt) return "existing";
    await tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, id));
    await tx.insert(outbox).values({ id });
    return "deleted";
  }
  const result = await appendVersion(tx, event, !saved, manual, transfers);
  if (result === "new" || result === "revision") await tx.insert(outbox).values({ id });
  return result;
}

// Callers own the transaction. Transfer the bytes only after it has committed.
export async function persist(
  tx: Transaction,
  event: Input,
  source: "live" | "manual",
  scope: StorePort["scope"],
) {
  await lock(tx, event.id);
  const transfers: Transfer[] = [];
  const status = await store(
    {
      scope,
      blocked: async (guildId, id) => {
        const rows = await tx
          .select()
          .from(blocked)
          .where(and(eq(blocked.guildId, guildId), eq(blocked.id, id)));
        return rows.length > 0;
      },
      append: () => append(tx, event, source === "manual", transfers),
    },
    event,
    source,
  );
  return { status, transfers };
}
export function timeline(db: Database, guildId: string, channelId: string) {
  const origin = alias(messages, "origin");
  return db
    .select({
      id: messages.id,
      author: messages.author,
      referenceKind: sql<"reply" | "forward" | null>`${messages.reference}->>'kind'`,
      referenceTarget: { guildId: origin.guildId, channelId: origin.channelId, id: origin.id },
      createdAt: messages.createdAt,
      deletedAt: messages.deletedAt,
      content: revisions.content,
      edited: sql<boolean>`${messages.current} > 1 OR ${revisions.at} <> ${messages.createdAt}`,
    })
    .from(messages)
    .innerJoin(
      revisions,
      and(eq(messages.id, revisions.id), eq(messages.current, revisions.revision)),
    )
    .leftJoin(origin, and(eq(origin.id, sql`${messages.reference}->>'id'`), allowed(db, origin)))
    .where(visible(db, guildId, channelId))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(100);
}

export async function findPosts(db: Database, ids: string[], includeVersions = false) {
  if (!ids.length) return [];
  const rows = await db
    .select({
      id: messages.id,
      guildId: messages.guildId,
      channelId: messages.channelId,
      author: messages.author,
      content: revisions.content,
      createdAt: messages.createdAt,
      deletedAt: messages.deletedAt,
      edited: sql<boolean>`${messages.current} > 1 OR ${revisions.at} <> ${messages.createdAt}`,
    })
    .from(messages)
    .innerJoin(
      revisions,
      and(eq(messages.id, revisions.id), eq(messages.current, revisions.revision)),
    )
    .where(and(inArray(messages.id, ids), allowed(db)));
  return includeVersions
    ? Promise.all(rows.map(async (row) => ({ ...row, source: await readForIndex(db, row.id) })))
    : rows;
}

export async function indexPending(db: Database) {
  const jobs = await db.select({ id: outbox.id }).from(outbox).limit(1);
  if (jobs.length) return true;
  return (
    (
      await db
        .select({ name: indexes.name })
        .from(indexes)
        .where(eq(indexes.state, "building"))
        .limit(1)
    ).length > 0
  );
}
