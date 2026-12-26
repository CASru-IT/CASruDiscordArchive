import { randomUUID } from "node:crypto";
import type { Database, Transaction } from "@casru/db";
import { and, asc, eq, gt, inArray, isNull, notExists, type SQL, sql } from "drizzle-orm";
import type { PendingReaction, ReactionChange, ReactionView } from "../../application/reactions.js";
import type { Storage } from "../../application/transfer.js";
import {
  type Emoji,
  emojiKey,
  type Reaction,
  type ReactionSummary,
} from "../../domain/observation.js";
import { allowed, lock } from "./access.js";
import {
  emojis,
  reactionEvents as events,
  reactionUsers as listed,
  messages,
  reactionSync as queue,
  reactions,
  users,
} from "./schema.js";

type Source = "live" | "sync";
type Row = typeof reactions.$inferSelect;

const rowOf = (messageId: string, key: string) =>
  and(eq(reactions.messageId, messageId), eq(reactions.emojiKey, key));
const listedOf = (messageId: string, key: string) =>
  and(eq(listed.messageId, messageId), eq(listed.emojiKey, key));
const userOf = (messageId: string, key: string, userId: string, burst: boolean) =>
  and(listedOf(messageId, key), eq(listed.userId, userId), eq(listed.burst, burst));

async function record(
  tx: Transaction,
  row: Pick<Row, "messageId" | "emojiKey" | "emojiId" | "name" | "animated">,
  change: { userId: string | null; burst: boolean; action: "add" | "remove"; source: Source },
) {
  const { messageId, emojiKey, emojiId, name, animated } = row;
  await tx.insert(events).values({ messageId, emojiKey, emojiId, name, animated, ...change });
}

async function remember(tx: Transaction, id: string, name?: string) {
  const insert = tx.insert(users).values({ id, name });
  await (name
    ? insert.onConflictDoUpdate({ target: users.id, set: { name } })
    : insert.onConflictDoNothing());
}

// A failed download is tried again when the emoji is seen again.
export async function want(tx: Transaction, { id, animated }: Emoji) {
  if (!id) return;
  await tx
    .insert(emojis)
    .values({ id, animated, status: "pending" })
    .onConflictDoUpdate({
      target: emojis.id,
      set: { status: "pending" },
      setWhere: eq(emojis.status, "failed"),
    });
}

async function ensure(tx: Transaction, messageId: string, emoji: Emoji) {
  const key = emojiKey(emoji);
  await tx
    .insert(reactions)
    .values({
      messageId,
      emojiKey: key,
      emojiId: emoji.id,
      name: emoji.name,
      animated: emoji.animated,
    })
    .onConflictDoUpdate({
      target: [reactions.messageId, reactions.emojiKey],
      set: { name: emoji.name },
    });
  await want(tx, emoji);
  const [row] = await tx.select().from(reactions).where(rowOf(messageId, key));
  if (!row) throw Error("リアクションを保存できません");
  return row;
}

const shift = (tx: Transaction, row: Row, by: number) =>
  tx
    .update(reactions)
    .set({ count: sql`greatest(0, ${reactions.count} + ${by})` })
    .where(rowOf(row.messageId, row.emojiKey));

async function add(tx: Transaction, row: Row, userId: string, burst: boolean, source: Source) {
  const inserted = await tx
    .insert(listed)
    .values({ messageId: row.messageId, emojiKey: row.emojiKey, userId, burst })
    .onConflictDoNothing()
    .returning();
  if (!inserted.length) return false;
  await record(tx, row, { userId, burst, action: "add", source });
  return true;
}

// Everything on one emoji goes away. Owners never listed leave a single anonymous entry.
async function clear(tx: Transaction, row: Row, source: Source) {
  const present = await tx.select().from(listed).where(listedOf(row.messageId, row.emojiKey));
  for (const { userId, burst } of present)
    await record(tx, row, { userId, burst, action: "remove", source });
  if (row.count > present.length)
    await record(tx, row, { userId: null, burst: false, action: "remove", source });
  await tx.delete(listed).where(listedOf(row.messageId, row.emojiKey));
  await tx.update(reactions).set({ count: 0 }).where(rowOf(row.messageId, row.emojiKey));
  await tx
    .delete(queue)
    .where(and(eq(queue.messageId, row.messageId), eq(queue.emojiKey, row.emojiKey)));
  return present.length > 0 || row.count > 0;
}

// The caller holds the post's lock and has checked that it may be written.
export async function recordReaction(tx: Transaction, messageId: string, event: Reaction) {
  if (event.action === "clear") {
    const rows = await tx
      .select()
      .from(reactions)
      .where(
        and(
          eq(reactions.messageId, messageId),
          event.emoji ? eq(reactions.emojiKey, emojiKey(event.emoji)) : undefined,
        ),
      )
      .orderBy(reactions.sequence);
    let changed = false;
    for (const row of rows) changed = (await clear(tx, row, "live")) || changed;
    return changed ? "revision" : "existing";
  }
  const { userId, burst } = event;
  await remember(tx, userId, event.userName);
  const row = await ensure(tx, messageId, event.emoji);
  if (event.action === "add") {
    if (!(await add(tx, row, userId, burst, "live"))) return "existing";
    await shift(tx, row, 1);
    return "revision";
  }
  const removed = await tx
    .delete(listed)
    .where(userOf(messageId, row.emojiKey, userId, burst))
    .returning();
  if (!removed.length) {
    const [last] = await tx
      .select({ action: events.action })
      .from(events)
      .where(
        and(
          eq(events.messageId, messageId),
          eq(events.emojiKey, row.emojiKey),
          eq(events.userId, userId),
          eq(events.burst, burst),
        ),
      )
      .orderBy(sql`${events.id} desc`)
      .limit(1);
    if (last?.action === "remove") return "existing";
  }
  await record(tx, row, { userId, burst, action: "remove", source: "live" });
  // The removed reaction may never have been counted here. Everyone still listed has one.
  const stillListed = sql`(select count(*) from ${listed} where ${listedOf(messageId, row.emojiKey)})`;
  await tx
    .update(reactions)
    .set({ count: sql`greatest(${reactions.count} - 1, ${stillListed})` })
    .where(rowOf(messageId, row.emojiKey));
  return "revision";
}

// Live changes after the mark are newer than what was fetched and win over it.
async function newer(tx: Transaction, messageId: string, key: string, mark: string) {
  const rows = await tx
    .select({ userId: events.userId, burst: events.burst })
    .from(events)
    .where(
      and(
        eq(events.messageId, messageId),
        eq(events.emojiKey, key),
        eq(events.source, "live"),
        gt(events.id, BigInt(mark)),
      ),
    );
  return {
    any: rows.length > 0,
    all: rows.some((r) => r.userId === null),
    has: (userId: string, burst: boolean) =>
      rows.some((r) => r.userId === userId && r.burst === burst),
  };
}

export async function applySummary(tx: Transaction, messageId: string, summary: ReactionSummary) {
  const present = new Set<string>();
  for (const { emoji, count, burst } of summary.items) {
    const row = await ensure(tx, messageId, emoji);
    present.add(row.emojiKey);
    if (!(await newer(tx, messageId, row.emojiKey, summary.mark)).any)
      await tx.update(reactions).set({ count }).where(rowOf(messageId, row.emojiKey));
    // Super reactions recorded earlier need their list too, to learn that they are gone.
    const [stored] = await tx
      .select({ userId: listed.userId })
      .from(listed)
      .where(and(listedOf(messageId, row.emojiKey), eq(listed.burst, true)))
      .limit(1);
    const wanted = burst > 0 || !!stored;
    await tx
      .insert(queue)
      .values({ messageId, emojiKey: row.emojiKey, burst: wanted })
      .onConflictDoUpdate({ target: [queue.messageId, queue.emojiKey], set: { burst: wanted } });
  }
  const gone = await tx
    .select()
    .from(reactions)
    .where(and(eq(reactions.messageId, messageId), gt(reactions.count, 0)))
    .orderBy(reactions.sequence);
  for (const row of gone) {
    if (present.has(row.emojiKey)) continue;
    const live = await newer(tx, messageId, row.emojiKey, summary.mark);
    if (!live.any) {
      await clear(tx, row, "sync");
      continue;
    }
    const before = await tx.select().from(listed).where(listedOf(messageId, row.emojiKey));
    for (const { userId, burst } of before) {
      if (live.all || live.has(userId, burst)) continue;
      await tx.delete(listed).where(userOf(messageId, row.emojiKey, userId, burst));
      await record(tx, row, { userId, burst, action: "remove", source: "sync" });
      await shift(tx, row, -1);
    }
  }
}

export const reactionQueue = {
  // The newest event so far. Taken before a request so that later events can be told apart.
  async mark(db: Database | Transaction) {
    const rows = await db.execute<{ mark: string }>(
      sql`select (case when is_called then last_value else 0 end)::text as mark from reaction_events_id_seq`,
    );
    return rows[0]?.mark ?? "0";
  },
  async next(
    db: Database | Transaction,
    guildId: string,
    channelId: string,
  ): Promise<PendingReaction | undefined> {
    const [row] = await db
      .select({
        messageId: queue.messageId,
        emojiKey: queue.emojiKey,
        burst: queue.burst,
        id: reactions.emojiId,
        name: reactions.name,
      })
      .from(queue)
      .innerJoin(messages, eq(messages.id, queue.messageId))
      .innerJoin(
        reactions,
        and(eq(reactions.messageId, queue.messageId), eq(reactions.emojiKey, queue.emojiKey)),
      )
      .where(and(eq(messages.guildId, guildId), eq(messages.channelId, channelId), allowed(db)))
      .orderBy(queue.messageId, reactions.sequence)
      .limit(1);
    if (!row) return;
    const { id, name, ...pending } = row;
    return { ...pending, emoji: { id, name } };
  },
  async apply(
    db: Database | Transaction,
    item: Pick<PendingReaction, "messageId" | "emojiKey">,
    found: { id: string; name: string; burst: boolean }[],
    mark: string,
  ) {
    const { messageId, emojiKey: key } = item;
    await db.transaction(async (tx) => {
      await lock(tx, messageId);
      const task = and(eq(queue.messageId, messageId), eq(queue.emojiKey, key));
      // A post erased or a reaction cleared meanwhile has nothing left to fill.
      const [wanted] = await tx.select().from(queue).where(task);
      const [row] = await tx
        .select()
        .from(reactions)
        .innerJoin(messages, eq(messages.id, reactions.messageId))
        .where(and(rowOf(messageId, key), allowed(tx)));
      if (!wanted || !row) {
        await tx.delete(queue).where(task);
        return;
      }
      const emoji = row.message_reactions;
      const live = await newer(tx, messageId, key, mark);
      if (!live.all) {
        const before = await tx.select().from(listed).where(listedOf(messageId, key));
        for (const user of found) {
          await remember(tx, user.id, user.name);
          if (!live.has(user.id, user.burst)) await add(tx, emoji, user.id, user.burst, "sync");
        }
        for (const { userId, burst } of before) {
          // A list that was not read says nothing about who is in it.
          if (live.has(userId, burst) || (burst && !wanted.burst)) continue;
          if (found.some((u) => u.id === userId && u.burst === burst)) continue;
          await tx.delete(listed).where(userOf(messageId, key, userId, burst));
          await record(tx, emoji, { userId, burst, action: "remove", source: "sync" });
        }
        const now = await tx.select().from(listed).where(listedOf(messageId, key));
        await tx.update(reactions).set({ count: now.length }).where(rowOf(messageId, key));
      }
      await tx.delete(queue).where(task);
    });
  },
  // The list cannot be read, for example because the post is gone from Discord.
  async drop(db: Database | Transaction, item: Pick<PendingReaction, "messageId" | "emojiKey">) {
    await db
      .delete(queue)
      .where(and(eq(queue.messageId, item.messageId), eq(queue.emojiKey, item.emojiKey)));
  },
};

const imageColumns = { status: emojis.status, key: emojis.key };
const picture = (status: string | null) => status === "saved";
// Code point order, independent of the database's collation.
const byName = (a: { id: string; name: string | null }, b: { id: string; name: string | null }) => {
  const [x, y] = [a.name ?? a.id, b.name ?? b.id];
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1;
};

// Callers restrict the IDs to posts that may be shown.
export async function currentReactions(db: Database | Transaction, ids: string[]) {
  const found = new Map<string, ReactionView[]>();
  if (!ids.length) return found;
  const rows = await db
    .select({ row: reactions, image: imageColumns, userId: listed.userId, userName: users.name })
    .from(reactions)
    .leftJoin(emojis, eq(emojis.id, reactions.emojiId))
    .leftJoin(
      listed,
      and(eq(listed.messageId, reactions.messageId), eq(listed.emojiKey, reactions.emojiKey)),
    )
    .leftJoin(users, eq(users.id, listed.userId))
    .where(and(inArray(reactions.messageId, ids), gt(reactions.count, 0)))
    .orderBy(reactions.messageId, reactions.sequence);
  const views = new Map<string, ReactionView>();
  for (const { row, image, userId, userName } of rows) {
    const id = JSON.stringify([row.messageId, row.emojiKey]);
    let view = views.get(id);
    if (!view) {
      const saved = picture(image?.status ?? null);
      view = {
        emoji: {
          id: row.emojiId,
          name: row.name,
          animated: row.animated,
          image: saved,
          key: saved ? (image?.key ?? null) : null,
        },
        count: row.count,
        users: [],
      };
      views.set(id, view);
      const list = found.get(row.messageId) ?? [];
      list.push(view);
      found.set(row.messageId, list);
    }
    // Normal and super reactions of one person are one person.
    if (userId && !view.users.some((u) => u.id === userId))
      view.users.push({ id: userId, name: userName });
  }
  for (const view of views.values()) view.users.sort(byName);
  return found;
}

export async function reactionChanges(
  db: Database | Transaction,
  messageId: string,
  visibility?: SQL,
): Promise<ReactionChange[]> {
  const rows = await db
    .select({ event: events, status: emojis.status, userName: users.name })
    .from(events)
    .innerJoin(messages, eq(messages.id, events.messageId))
    .leftJoin(emojis, eq(emojis.id, events.emojiId))
    .leftJoin(users, eq(users.id, events.userId))
    .where(and(eq(events.messageId, messageId), visibility))
    .orderBy(asc(events.id));
  return rows.map(({ event, status, userName }) => ({
    at: event.at,
    action: event.action,
    source: event.source,
    burst: event.burst,
    emoji: {
      id: event.emojiId,
      name: event.name,
      animated: event.animated,
      image: picture(status),
    },
    user: event.userId ? { id: event.userId, name: userName } : null,
  }));
}

export async function reactionUserIds(tx: Transaction, messageId: string) {
  const rows = await tx
    .selectDistinct({ id: events.userId })
    .from(events)
    .where(eq(events.messageId, messageId));
  return rows.flatMap((r) => (r.id ? [r.id] : []));
}

// Names are kept only while some record still refers to them.
export async function forgetUsers(tx: Transaction, ids: string[]) {
  if (!ids.length) return;
  await tx
    .delete(users)
    .where(
      and(
        inArray(users.id, ids),
        notExists(tx.select().from(events).where(eq(events.userId, users.id))),
      ),
    );
}

export function savedImages(db: Database | Transaction, ids: string[]) {
  if (!ids.length) return Promise.resolve([]);
  return db
    .select({ id: emojis.id, animated: emojis.animated, key: emojis.key })
    .from(emojis)
    .where(and(inArray(emojis.id, ids), eq(emojis.status, "saved")));
}

export async function findEmoji(db: Database, id: string) {
  const [row] = await db
    .select({ animated: emojis.animated, key: emojis.key })
    .from(emojis)
    .where(and(eq(emojis.id, id), eq(emojis.status, "saved")));
  return row?.key ? { animated: row.animated, key: row.key } : undefined;
}

// Emoji images have no announced size, so they are read whole, up to the source's limit.
export async function completeEmojis(
  db: Database,
  storage: Pick<Storage, "write" | "remove">,
  fetchImage: (id: string, animated: boolean) => Promise<Uint8Array>,
  canTransfer: () => boolean = () => true,
) {
  if (!canTransfer()) return;
  // A key marks a download in progress. Those left by a stopped process are cleared at startup.
  const unclaimed = and(eq(emojis.status, "pending"), isNull(emojis.key));
  const waiting = await db.select().from(emojis).where(unclaimed).limit(20);
  for (const { id, animated } of waiting) {
    const key = randomUUID();
    const claimed = await db
      .update(emojis)
      .set({ key })
      .where(and(eq(emojis.id, id), unclaimed))
      .returning({ id: emojis.id });
    if (!claimed.length) continue;
    const own = and(eq(emojis.id, id), eq(emojis.status, "pending"), eq(emojis.key, key));
    try {
      const bytes = await fetchImage(id, animated);
      await storage.write(
        key,
        (async function* () {
          yield bytes;
        })(),
        bytes.length,
      );
      await db.update(emojis).set({ status: "saved" }).where(own);
    } catch {
      await storage.remove(key);
      await db.update(emojis).set({ status: "failed", key: null }).where(own);
    }
  }
}

// Called before any download starts, so every remaining key belongs to a stopped process.
export async function recoverEmojis(db: Database, storage: Pick<Storage, "remove">) {
  const stale = await db
    .select({ id: emojis.id, key: emojis.key })
    .from(emojis)
    .where(eq(emojis.status, "pending"));
  for (const { id, key } of stale) {
    if (!key) continue;
    await storage.remove(key);
    await db
      .update(emojis)
      .set({ key: null })
      .where(and(eq(emojis.id, id), eq(emojis.key, key)));
  }
}
