import type { Database, SqlClient } from "@casru/db";
import type { CapturePlace } from "@casru/scope";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { ExportRecord } from "../../application/export.js";
import { allowed, visible } from "./access.js";
import { fileColumns, linkedFile } from "./files.js";
import { files, links, messages, revisions } from "./schema.js";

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

// One statement sees one snapshot, so versions and attachments always match the post.
export async function readForExport(db: Database, id: string): Promise<ExportRecord | undefined> {
  const rows = await db
    .select({
      post: {
        id: messages.id,
        guildId: messages.guildId,
        channelId: messages.channelId,
        author: messages.author,
        createdAt: messages.createdAt,
        deletedAt: messages.deletedAt,
        reference: messages.reference,
      },
      version: {
        revision: revisions.revision,
        at: revisions.at,
        current: sql<boolean>`${messages.current} = ${revisions.revision}`,
        content: revisions.content,
      },
      file: { ...fileColumns, key: files.key },
    })
    .from(messages)
    .innerJoin(revisions, eq(messages.id, revisions.id))
    .leftJoin(links, and(eq(links.messageId, revisions.id), eq(links.revision, revisions.revision)))
    .leftJoin(files, linkedFile)
    .where(and(eq(messages.id, id), allowed(db)))
    .orderBy(asc(revisions.at), asc(revisions.revision), files.id);
  const [first] = rows;
  if (!first) return;
  const versions = new Map<number, ExportRecord["versions"][number]>();
  for (const { version, file } of rows) {
    const entry = versions.get(version.revision) ?? { ...version, attachments: [] };
    if (file) entry.attachments.push(file);
    versions.set(version.revision, entry);
  }
  return { ...first.post, versions: [...versions.values()] };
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
export async function prepareExportGuard(client: SqlClient, places: CapturePlace[]) {
  const connection = await client.reserve();
  let released = false;
  const close = async () => {
    if (released) return;
    released = true;
    try {
      await connection`drop table if exists pg_temp.export_snapshot`;
    } finally {
      connection.release();
    }
  };
  let verified = 0n;
  try {
    await connection`begin isolation level repeatable read`;
    await connection`create temporary table export_snapshot (id text primary key, generation uuid not null, place_order bigint not null, created_at timestamptz not null) on commit preserve rows`;
    const rows = await connection`select count::text as count from message_erasures where id = 1`;
    verified = BigInt(rows[0]?.count ?? "0");
    await connection`insert into export_snapshot (id, generation, place_order, created_at)
      select m.id, m.generation, p.ordinality, m.created_at from messages m
      join jsonb_array_elements(${JSON.stringify(places)}::jsonb) with ordinality as p(value, ordinality)
        on m.guild_id = p.value->>'guildId' and m.channel_id = p.value->>'channelId' 
      where not exists (select 1 from blocked_messages b where b.message_id = m.id and b.guild_id = m.guild_id)
      on conflict (id) do nothing`;
    await connection`create index on export_snapshot (place_order, created_at, (length(id)), id)`;
    await connection`commit`;
  } catch (error) {
    await connection`rollback`.catch(() => {});
    await close();
    throw error;
  }
  let erased = false;
  return {
    async *ids() {
      let last: { place: string; at: string; id: string } | undefined;
      for (;;) {
        const rows: { place: string; at: string; id: string }[] = last
          ? await connection`select place_order::text as place, created_at::text as at, id from export_snapshot
              where (place_order, created_at, length(id), id) > (${last.place}::bigint, ${last.at}::timestamptz, length(${last.id}), ${last.id})
              order by place_order, created_at, length(id), id limit ${pageSize}`
          : await connection`select place_order::text as place, created_at::text as at, id from export_snapshot
              order by place_order, created_at, length(id), id limit ${pageSize}`;
        for (const row of rows) yield row.id;
        if (rows.length < pageSize) return;
        last = rows.at(-1);
      }
    },
    async check() {
      if (erased) return true;
      const rows = await connection`select count::text as count from message_erasures where id = 1`;
      const current = BigInt(rows[0]?.count ?? "0");
      if (current === verified) return false;
      const found = await connection`select exists (
        select 1 from export_snapshot s left join messages m on m.id = s.id
        where m.id is null or m.generation <> s.generation
          or exists (select 1 from blocked_messages b where b.message_id = m.id and b.guild_id = m.guild_id)
      ) as erased`;
      erased = !!found[0]?.erased;
      verified = current;
      return erased;
    },
    close,
  };
}
