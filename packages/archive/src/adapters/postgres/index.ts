import type { Database, Transaction } from "@casru/db";
import { and, asc, desc, eq, gt, inArray, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ReactionView } from "../../application/reactions.js";
import { type StorePort, store } from "../../application/store.js";
import type { IncomingFile, Transfer } from "../../application/transfer.js";
import type { ArchivedFile } from "../../domain/attachments.js";
import { contentEmojis, type Observation } from "../../domain/observation.js";
import { allowed, lock, visible } from "./access.js";
import { currentFiles } from "./files.js";
import { readForIndex } from "./history.js";
import { applySummary, currentReactions, recordReaction, want } from "./reactions.js";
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
export { history, reactionDetail, readForIndex } from "./history.js";
export { claimIndex, completeIndex, retryIndex } from "./outbox.js";
export {
  completeEmojis,
  findEmoji,
  reactionQueue,
} from "./reactions.js";
export { vectorJobs } from "./vector-jobs.js";
export { type VectorPlan, type VectorSource, vectorMarks, vectorStore } from "./vectors.js";

type Input = Observation<IncomingFile>;

async function append(tx: Transaction, event: Input, manual: boolean, transfers: Transfer[]) {
  const { id, channelId, guildId } = event;
  const [saved] = await tx.select().from(messages).where(eq(messages.id, id));
  if (saved && (saved.channelId !== channelId || saved.guildId !== guildId)) return "skipped";
  if (event.kind === "react") return saved ? recordReaction(tx, id, event) : "skipped";
  if (!saved) {
    if (event.kind !== "create") return "skipped";
    await tx.insert(messages).values({
      id,
      channelId,
      guildId,
      author: event.author,
      avatar: event.avatar,
      reference: event.reference,
      createdAt: new Date(event.createdAt),
    });
  } else if (event.kind === "create" && event.avatar && saved.avatar !== event.avatar) {
    await tx.update(messages).set({ avatar: event.avatar }).where(eq(messages.id, id));
  }
  if (event.kind === "delete") {
    if (saved?.deletedAt) return "existing";
    await tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, id));
    await tx.insert(outbox).values({ id });
    return "deleted";
  }
  if (event.kind === "preview") {
    await tx
      .update(messages)
      .set({ extra: event.extra })
      .where(and(eq(messages.id, id), eq(messages.current, 1)));
    return "existing";
  }
  const result = await appendVersion(tx, event, !saved, manual, transfers);
  if (result === "new" || result === "revision") await tx.insert(outbox).values({ id });
  if (result !== "skipped")
    for (const emoji of contentEmojis(event.content ?? "")) await want(tx, emoji);
  if (result !== "skipped" && event.extra !== undefined) {
    // A reading from before a later edit must not bring back what that edit replaced.
    const observed = event.editedAt ?? (event.kind === "create" ? event.createdAt : "");
    const newer = tx
      .select({ id: revisions.id })
      .from(revisions)
      .where(and(eq(revisions.id, id), gt(revisions.at, new Date(observed))));
    await tx
      .update(messages)
      .set({ extra: event.extra })
      .where(and(eq(messages.id, id), notExists(newer)));
  }
  if (result !== "skipped" && event.kind === "create" && event.reactions)
    await applySummary(tx, id, event.reactions);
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
type TimelineRow = {
  id: string;
  author: string;
  avatar: string | null;
  referenceKind: "reply" | "forward" | null;
  referenceTarget: { guildId: string; channelId: string; id: string } | null;
  createdAt: Date;
  deletedAt: Date | null;
  content: string;
  edited: boolean;
  reactions: ReactionView[];
  attachments: ArchivedFile[];
  extra: Record<string, unknown> | null;
};
export function timeline(db: Database, guildId: string, channelId: string): Promise<TimelineRow[]>;
export function timeline(
  db: Database,
  guildId: string,
  channelId: string,
  around: string | undefined,
): Promise<TimelineRow[] | null>;
export async function timeline(db: Database, guildId: string, channelId: string, around?: string) {
  const target = around
    ? (
        await db
          .select({ id: messages.id, createdAt: messages.createdAt })
          .from(messages)
          .where(and(visible(db, guildId, channelId), eq(messages.id, around)))
          .limit(1)
      )[0]
    : undefined;
  if (around && !target) return null;
  const origin = alias(messages, "origin");
  const read = (side: "before" | "after" | "latest") =>
    db
      .select({
        id: messages.id,
        author: messages.author,
        avatar: messages.avatar,
        extra: messages.extra,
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
      .where(
        and(
          visible(db, guildId, channelId),
          target && side !== "latest"
            ? side === "before"
              ? sql`(${messages.createdAt}, ${messages.id}) <= (${target.createdAt.toISOString()}, ${target.id})`
              : sql`(${messages.createdAt}, ${messages.id}) > (${target.createdAt.toISOString()}, ${target.id})`
            : undefined,
        ),
      )
      .orderBy(
        ...(side === "after"
          ? [asc(messages.createdAt), asc(messages.id)]
          : [desc(messages.createdAt), desc(messages.id)]),
      )
      .limit(side === "latest" ? 100 : 50);
  const withReactions = async (rows: Awaited<ReturnType<typeof read>>) => {
    const ids = rows.map((row) => row.id);
    const [reacted, attached] = await Promise.all([
      currentReactions(db, ids),
      currentFiles(db, ids),
    ]);
    return rows.map((row) => ({
      ...row,
      reactions: reacted.get(row.id) ?? [],
      attachments: attached.get(row.id) ?? [],
    }));
  };
  if (!target) return withReactions(await read("latest"));
  const [before, after] = await Promise.all([read("before"), read("after")]);
  if (!before.some((row) => row.id === target.id)) return null;
  return withReactions([...after.reverse(), ...before]);
}

// One indexed lookup per result, in the same order and visibility as timeline().
export async function searchContext(db: Database, ids: string[], anchor?: string) {
  const other = alias(messages, "earlier");
  const prior = db
    .select({ id: other.id })
    .from(other)
    .where(
      and(
        eq(other.guildId, messages.guildId),
        eq(other.channelId, messages.channelId),
        sql`(${other.createdAt}, ${other.id}) < (${messages.createdAt}, ${messages.id})`,
        allowed(db, other),
      ),
    )
    .orderBy(desc(other.createdAt), desc(other.id))
    .limit(1);
  const rows = await db
    .select({ id: messages.id, previous: sql<string | null>`(${prior})` })
    .from(messages)
    .where(and(inArray(messages.id, anchor ? [...ids, anchor] : ids), allowed(db)));
  const attached = await currentFiles(db, ids);
  return new Map(
    rows.map(({ id, previous }) => [
      id,
      {
        previous,
        files: (attached.get(id) ?? [])
          .filter((f) => f.status === "saved")
          .map(({ id, name, size }) => ({ id, name, size })),
      },
    ]),
  );
}

export async function findPosts(db: Database, ids: string[], includeVersions = false) {
  if (!ids.length) return [];
  const rows = await db
    .select({
      id: messages.id,
      guildId: messages.guildId,
      channelId: messages.channelId,
      author: messages.author,
      avatar: messages.avatar,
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

// Candidates come from the archive, scoped to the same saved locations as search.
export async function searchAuthors(
  db: Database,
  places: { guildId: string; channelId: string }[],
  query: string,
) {
  if (!places.length) return [];
  return db
    .select({
      name: messages.author,
      guildIds: sql<string[]>`array_agg(distinct ${messages.guildId} order by ${messages.guildId})`,
    })
    .from(messages)
    .where(
      and(
        allowed(db),
        sql`exists (select 1 from jsonb_to_recordset(${JSON.stringify(places)}::jsonb) as p("guildId" text, "channelId" text) where p."guildId" = ${messages.guildId} and p."channelId" = ${messages.channelId})`,
        sql`position(lower(${query}) in lower(${messages.author})) > 0`,
      ),
    )
    .groupBy(messages.author)
    .orderBy(asc(messages.author))
    .limit(200);
}
