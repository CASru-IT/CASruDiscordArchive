import type { Database } from "@casru/db";
import type { CapturePlace } from "@casru/scope";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import type { ExportRecord } from "../../application/export.js";
import { allowed, visible } from "./access.js";
import { fileColumns, linkedFile } from "./files.js";
import { erasures, files, links, messages, revisions } from "./schema.js";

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

// Create one per export. While no post has been erased since the last call, a single-row read
// covers every post sent so far. Otherwise an unrelated erasure costs one pass over their IDs.
export function erasureGuard(db: Database) {
  let verified: string | undefined;
  return async (ids: ReadonlySet<string>) => {
    const [row] = await db.select({ count: sql<string>`${erasures.count}::text` }).from(erasures);
    // Read before the posts: an erasure in between is found now or by the next call.
    const current = row?.count ?? "0";
    if (current === verified) return false;
    const all = [...ids];
    for (let at = 0; at < all.length; at += checkSize) {
      const part = all.slice(at, at + checkSize);
      const [found] = await db
        .select({ n: count() })
        .from(messages)
        .where(and(inArray(messages.id, part), allowed(db)));
      if (found?.n !== part.length) return true;
    }
    verified = current;
    return false;
  };
}
