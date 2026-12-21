import type { Database, Transaction } from "@casru/db";
import { and, desc, eq, max, notExists, sql } from "drizzle-orm";
import { type StorePort, store } from "../../application/store.js";
import type { Observation } from "../../domain/observation.js";
import { blocked, messages, outbox, revisions } from "./schema.js";

async function append(tx: Transaction, event: Observation) {
  const { id, channelId, guildId } = event;
  const [saved] = await tx.select().from(messages).where(eq(messages.id, id));
  if (saved && (saved.channelId !== channelId || saved.guildId !== guildId)) return "skipped";
  if (!saved) {
    if (event.kind !== "create") return "skipped";
    const at = new Date(event.editedAt ?? event.createdAt);
    await tx.insert(messages).values({
      id,
      channelId,
      guildId,
      author: event.author,
      reference: event.reference,
      createdAt: new Date(event.createdAt),
    });
    await tx.insert(revisions).values({ id, revision: 1, at, content: event.content });
  } else if (event.kind === "delete") {
    if (saved.deletedAt) return "existing";
    await tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, id));
  } else if (event.editedAt) {
    const at = new Date(event.editedAt);
    const [same] = await tx
      .select({ revision: revisions.revision })
      .from(revisions)
      .where(and(eq(revisions.id, id), eq(revisions.at, at), eq(revisions.content, event.content)))
      .limit(1);
    if (same) return "existing";
    const [last] = await tx
      .select({ at: max(revisions.at), n: max(revisions.revision) })
      .from(revisions)
      .where(eq(revisions.id, id));
    const revision = (last?.n ?? 0) + 1;
    await tx.insert(revisions).values({ id, revision, at, content: event.content });
    if (!last?.at || at >= last.at)
      await tx.update(messages).set({ current: revision }).where(eq(messages.id, id));
  } else return "existing";
  await tx.insert(outbox).values({ id });
  if (!saved) return "new";
  return event.kind === "delete" ? "deleted" : "revision";
}

// Callers own the transaction so a future history job can also commit its cursor atomically.
export async function persist(
  tx: Transaction,
  event: Observation,
  source: "live" | "manual",
  scope: StorePort["scope"],
) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${event.id}, 0))`);
  return store(
    {
      scope,
      blocked: async (guildId, id) => {
        const rows = await tx
          .select()
          .from(blocked)
          .where(and(eq(blocked.guildId, guildId), eq(blocked.id, id)));
        return rows.length > 0;
      },
      append: (event) => append(tx, event),
    },
    event,
    source,
  );
}
function visible(db: Database, guildId: string, channelId: string) {
  return and(
    eq(messages.guildId, guildId),
    eq(messages.channelId, channelId),
    notExists(
      db
        .select()
        .from(blocked)
        .where(and(eq(blocked.id, messages.id), eq(blocked.guildId, messages.guildId))),
    ),
  );
}
export function history(db: Database, guildId: string, channelId: string, id: string) {
  return db
    .select({
      revision: revisions.revision,
      content: revisions.content,
      at: revisions.at,
      current: sql<boolean>`${messages.current} = ${revisions.revision}`,
    })
    .from(messages)
    .innerJoin(revisions, eq(messages.id, revisions.id))
    .where(and(visible(db, guildId, channelId), eq(messages.id, id)))
    .orderBy(desc(revisions.at), desc(revisions.revision));
}
export function timeline(db: Database, guildId: string, channelId: string) {
  return db
    .select({
      id: messages.id,
      author: messages.author,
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
    .where(visible(db, guildId, channelId))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(100);
}
