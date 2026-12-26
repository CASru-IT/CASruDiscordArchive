import type { Database, SqlClient } from "@casru/db";
import type { CapturePlace } from "@casru/scope";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { contentEmojis } from "../../domain/observation.js";
import { allowed, visible } from "./access.js";
import { currentReactions, reactionChanges, savedImages } from "./reactions.js";
import { messages } from "./schema.js";
import { readVersions } from "./version-rows.js";

const pageSize = 1000;
const checkSize = 5000;

// Place by place, oldest first. Each page continues in the timeline index, so no transaction or
// connection is held while the receiver downloads. IDs differ in length and sort as numbers.
export async function* listExportMessageIds(db: Database, places: CapturePlace[]) {
  const digits = sql`length(${messages.id})`;
  for (const { guildId, channelId } of places) {
    let last: { id: string; at: string } | undefined;
    do {
      const after = last
        ? sql`${messages.createdAt} >= ${last.at}::timestamptz and
          (${messages.createdAt}, ${digits}, ${messages.id}) >
          (${last.at}::timestamptz, length(${last.id}), ${last.id})`
        : undefined;
      const rows: { id: string; at: string }[] = await db
        .select({ id: messages.id, at: sql<string>`${messages.createdAt}::text` })
        .from(messages)
        .where(and(visible(db, guildId, channelId), after))
        .orderBy(asc(messages.createdAt), asc(digits), asc(messages.id))
        .limit(pageSize);
      for (const { id } of rows) yield id;
      last = rows.length === pageSize ? rows.at(-1) : undefined;
    } while (last);
  }
}

// Under the search snapshot, `db` is that transaction, so reactions match the versions.
export async function readForExport(db: Database, id: string) {
  const record = await readVersions(db, id, allowed(db));
  if (!record) return;
  const written = record.versions.flatMap((version) => contentEmojis(version.content));
  return {
    ...record,
    emojis: await savedImages(db, [...new Set(written.map((emoji) => emoji.id as string))]),
    reactions: (await currentReactions(db, [id])).get(id) ?? [],
    reactionHistory: await reactionChanges(db, id),
  };
}

export async function exportMessageExists(db: Database, id: string) {
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, id), allowed(db)));
  return rows.length > 0;
}

// Compatibility guard for callers that provide only already enumerated IDs.
// Production exports use the scoped snapshot below, which also covers unread records.
export function erasureGuard(db: Database) {
  const generations = new Map<string, string>();
  let erased = false;
  return async (ids: ReadonlySet<string>) => {
    if (erased) return true;
    const all = [...ids];
    for (let at = 0; at < all.length; at += checkSize) {
      const part = all.slice(at, at + checkSize);
      const rows = await db
        .select({ id: messages.id, generation: messages.generation })
        .from(messages)
        .where(and(inArray(messages.id, part), allowed(db)));
      if (rows.length !== part.length) {
        erased = true;
        return true;
      }
      for (const row of rows) {
        const prior = generations.get(row.id);
        if (prior && prior !== row.generation) {
          erased = true;
          return true;
        }
        generations.set(row.id, row.generation);
      }
    }
    return false;
  };
}

// Dedicated temporary state contains only IDs and random generations and is destroyed on close.
export async function prepareExportGuard(
  client: SqlClient,
  places: CapturePlace[],
  signal?: AbortSignal,
  searchSnapshot = false,
) {
  const connection = await client.reserve().signal(signal);
  let snapshotDb: Database | undefined;
  let transactionOpen = false;
  let released = false;
  const close = async () => {
    if (released) return;
    released = true;
    try {
      if (transactionOpen) {
        await connection`rollback`;
        transactionOpen = false;
      }
      await connection`drop table if exists pg_temp.export_selection`;
      await connection`drop table if exists pg_temp.export_snapshot`;
    } finally {
      connection.release();
    }
  };
  let verified = 0n;
  try {
    if (searchSnapshot) {
      const cancellable = new Proxy(connection, {
        get(target, key, receiver) {
          if (key === "options") return client.options;
          if (key === "unsafe")
            return (...args: Parameters<SqlClient["unsafe"]>) => {
              const query = target.unsafe(...args);
              return signal ? query.signal(signal) : query;
            };
          return Reflect.get(target, key, receiver);
        },
      });
      snapshotDb = drizzle(cancellable as unknown as SqlClient) as Database;
    }
    await connection`begin isolation level repeatable read`.signal(signal);
    transactionOpen = true;
    await connection`create temporary table export_snapshot (id text primary key, generation uuid not null, place_order bigint not null, created_at timestamptz not null) on commit preserve rows`.signal(
      signal,
    );
    const rows =
      await connection`select count::text as count from message_erasures where id = 1`.signal(
        signal,
      );
    verified = BigInt(rows[0]?.count ?? "0");
    await connection`insert into export_snapshot (id, generation, place_order, created_at)
      select m.id, m.generation, p.ordinality, m.created_at from messages m
      join jsonb_array_elements(${JSON.stringify(places)}::jsonb) with ordinality as p(value, ordinality)
        on m.guild_id = p.value->>'guildId' and m.channel_id = p.value->>'channelId'
      where not exists (select 1 from blocked_messages b where b.message_id = m.id and b.guild_id = m.guild_id)
      on conflict (id) do nothing`.signal(signal);
    await connection`create index on export_snapshot (place_order, created_at, (length(id)), id)`.signal(
      signal,
    );
    if (!searchSnapshot) {
      await connection`commit`.signal(signal);
      transactionOpen = false;
    }
  } catch (error) {
    await connection`rollback`.catch(() => {});
    transactionOpen = false;
    await close();
    throw error;
  }
  let erased = false;
  let selected = false;
  return {
    snapshotRead: (id: string) =>
      snapshotDb ? readForExport(snapshotDb, id) : Promise.resolve(undefined),
    async select(candidates: AsyncIterable<string>) {
      await connection`create temporary table export_selection (id text primary key, rank bigint not null) on commit preserve rows`.signal(
        signal,
      );
      let rank = 0;
      let batch: string[] = [];
      async function insert() {
        if (!batch.length) return;
        await connection`insert into export_selection (id, rank)
          select s.id, ${rank}::bigint + c.ordinality from jsonb_array_elements_text(${JSON.stringify(batch)}::jsonb) with ordinality as c(id, ordinality)
          join export_snapshot s on s.id = c.id on conflict (id) do nothing`.signal(signal);
        rank += batch.length;
        batch = [];
      }
      for await (const id of candidates) {
        batch.push(id);
        if (batch.length === pageSize) await insert();
      }
      await insert();
      await connection`create index on export_selection (rank)`.signal(signal);
      selected = true;
      if (transactionOpen) {
        await connection`commit`.signal(signal);
        transactionOpen = false;
      }
    },
    async *ids() {
      if (selected) {
        let after = "0";
        for (;;) {
          const rows = await connection<
            { id: string; rank: string }[]
          >`select id, rank::text as rank from export_selection
            where export_selection.rank > ${after}::bigint order by export_selection.rank limit ${pageSize}`.signal(
            signal,
          );
          for (const row of rows) yield row.id;
          if (rows.length < pageSize) return;
          after = rows.at(-1)!.rank;
        }
      }
      let last: { place: string; at: string; id: string } | undefined;
      for (;;) {
        const rows: { place: string; at: string; id: string }[] = last
          ? await connection<
              { place: string; at: string; id: string }[]
            >`select place_order::text as place, created_at::text as at, id from export_snapshot
              where (place_order, created_at, length(id), id) > (${last.place}::bigint, ${last.at}::timestamptz, length(${last.id}), ${last.id})
              order by place_order, created_at, length(id), id limit ${pageSize}`.signal(signal)
          : await connection<
              { place: string; at: string; id: string }[]
            >`select place_order::text as place, created_at::text as at, id from export_snapshot
              order by place_order, created_at, length(id), id limit ${pageSize}`.signal(signal);
        for (const row of rows) yield row.id;
        if (rows.length < pageSize) return;
        last = rows.at(-1);
      }
    },
    async check() {
      if (erased) return true;
      const rows =
        await connection`select count::text as count from message_erasures where id = 1`.signal(
          signal,
        );
      const current = BigInt(rows[0]?.count ?? "0");
      if (current === verified) return false;
      const found = selected
        ? await connection`select exists (
            select 1 from export_selection e join export_snapshot s on s.id = e.id
            left join messages m on m.id = s.id
            where m.id is null or m.generation <> s.generation
              or exists (select 1 from blocked_messages b where b.message_id = m.id and b.guild_id = m.guild_id)
          ) as erased`.signal(signal)
        : await connection`select exists (
            select 1 from export_snapshot s left join messages m on m.id = s.id
            where m.id is null or m.generation <> s.generation
              or exists (select 1 from blocked_messages b where b.message_id = m.id and b.guild_id = m.guild_id)
          ) as erased`.signal(signal);
      erased = !!found[0]?.erased;
      verified = current;
      return erased;
    },
    close,
  };
}
