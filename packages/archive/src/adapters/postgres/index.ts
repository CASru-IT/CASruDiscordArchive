import type { Database, Transaction } from "@casru/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type StorePort, store } from "../../application/store.js";
import type { IncomingFile, Transfer } from "../../application/transfer.js";
import type { ArchivedFile } from "../../domain/attachments.js";
import type { Observation } from "../../domain/observation.js";
import { allowed, lock, visible } from "./access.js";
import { fileColumns, linkedFile } from "./files.js";
import { blocked, files, links, messages, outbox, revisions } from "./schema.js";
import { appendVersion } from "./versions.js";

export { erase, pendingRemovals, retryRemovals } from "./erase.js";
export { completeFiles, findFile, getPolicy, recoverFiles, setPolicy } from "./files.js";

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
export async function history(db: Database, guildId: string, channelId: string, id: string) {
  const rows = await db
    .select({
      revision: revisions.revision,
      content: revisions.content,
      at: revisions.at,
      current: sql<boolean>`${messages.current} = ${revisions.revision}`,
      attachment: fileColumns,
    })
    .from(messages)
    .innerJoin(revisions, eq(messages.id, revisions.id))
    .leftJoin(links, and(eq(links.messageId, revisions.id), eq(links.revision, revisions.revision)))
    .leftJoin(files, linkedFile)
    .where(and(visible(db, guildId, channelId), eq(messages.id, id)))
    .orderBy(desc(revisions.at), desc(revisions.revision), files.id);
  const result = new Map<
    number,
    { revision: number; content: string; at: Date; current: boolean; attachments: ArchivedFile[] }
  >();
  for (const { attachment, ...row } of rows) {
    const version = result.get(row.revision) ?? { ...row, attachments: [] as ArchivedFile[] };
    if (attachment) version.attachments.push(attachment);
    result.set(row.revision, version);
  }
  return [...result.values()];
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
