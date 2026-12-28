import type { Database } from "@casru/db";
import { and, count, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { Storage } from "../../application/transfer.js";
import { lock } from "./access.js";
import { forgetUsers, reactionUserIds } from "./reactions.js";
import { blocked, cleanup, erasures, files, messages, outbox } from "./schema.js";
import { eraseVectors, lockVectorSource } from "./vectors.js";

type Remove = Pick<Storage, "remove">;
export async function pendingRemovals(db: Database) {
  const [row] = await db.select({ pending: count() }).from(cleanup);
  return row?.pending ?? 0;
}

export async function discardUnpublished(db: Database, storage: Remove, key: string) {
  // The original erasure may already have finished before the transfer wrote its bytes.
  await db
    .insert(cleanup)
    .values({ key })
    .onConflictDoUpdate({ target: cleanup.key, set: { writing: false } });
  await removeKeys(db, storage, [key]);
}

async function removeKeys(db: Database, storage: Remove, keys: string[]) {
  for (const key of keys) {
    try {
      await storage.remove(key);
    } catch {
      await db
        .update(cleanup)
        .set({ attempts: sql`${cleanup.attempts}+1`, next: sql`now()+interval '1 minute'` })
        .where(eq(cleanup.key, key));
      continue;
    }
    await db.delete(cleanup).where(eq(cleanup.key, key));
  }
}

export async function retryRemovals(db: Database, storage: Remove) {
  const due = await db
    .select({ key: cleanup.key })
    .from(cleanup)
    .where(and(eq(cleanup.writing, false), lte(cleanup.next, sql`now()`)))
    .orderBy(cleanup.next)
    .limit(100);
  await removeKeys(
    db,
    storage,
    due.map((row) => row.key),
  );
}

// The cleanup queue holds only random volume keys. A later capture gets new keys.
export async function erase(
  db: Database,
  storage: Remove,
  guildId: string,
  channelId: string,
  id: string,
  prevent: boolean,
  options?: { restore: true },
) {
  const result = await db.transaction(async (tx) => {
    // Never hold the ingestion lock while waiting for a vector writer.
    await lockVectorSource(tx, id);
    await lock(tx, id);
    const [message] = await tx
      .select({ guildId: messages.guildId, channelId: messages.channelId })
      .from(messages)
      .where(eq(messages.id, id));
    if (message && (message.guildId !== guildId || message.channelId !== channelId)) return;
    if (options?.restore) {
      const conflicts = await tx
        .select({ guildId: blocked.guildId })
        .from(blocked)
        .where(eq(blocked.id, id));
      if (conflicts.some((row) => row.guildId !== guildId)) return;
    }
    const [prior] = await tx
      .select({ id: blocked.id })
      .from(blocked)
      .where(and(eq(blocked.guildId, guildId), eq(blocked.id, id)));
    if (!message) {
      if (prior) return { blocked: true, keys: [] };
      if (options?.restore && prevent) {
        // An approved erasure can postdate the snapshot, including the message itself.
        await tx.insert(blocked).values({ guildId, id });
        await tx.insert(outbox).values({ id });
        return { blocked: true, keys: [] };
      }
      return;
    }
    if (prevent) await tx.insert(blocked).values({ guildId, id }).onConflictDoNothing();
    const rows = await tx
      .select({ key: files.key, status: files.status })
      .from(files)
      .where(and(eq(files.messageId, id), isNotNull(files.key)));
    const tasks = rows.flatMap(({ key, status }) =>
      key ? [{ key, writing: status === "pending" }] : [],
    );
    if (tasks.length) await tx.insert(cleanup).values(tasks).onConflictDoNothing();
    const keys = tasks.map((task) => task.key);
    const reacted = await reactionUserIds(tx, id);
    await eraseVectors(tx, id);
    await tx.delete(messages).where(eq(messages.id, id));
    await forgetUsers(tx, reacted);
    await tx.insert(outbox).values({ id });
    // Last, because concurrent erasures wait here for each other until the commit.
    await tx
      .insert(erasures)
      .values({ id: 1, count: 1n })
      .onConflictDoUpdate({ target: erasures.id, set: { count: sql`${erasures.count}+1` } });
    return {
      blocked: prevent || !!prior,
      keys,
      ready: tasks.filter((t) => !t.writing).map((t) => t.key),
    };
  });
  if (!result) return;
  const { keys } = result;
  await removeKeys(db, storage, result.ready ?? []);
  const [row] = keys.length
    ? await db.select({ pending: count() }).from(cleanup).where(inArray(cleanup.key, keys))
    : [];
  return { blocked: result.blocked, pending: row?.pending ?? 0 };
}
