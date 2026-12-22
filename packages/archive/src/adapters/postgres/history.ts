import type { Database, Transaction } from "@casru/db";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import type { ArchivedFile } from "../../domain/attachments.js";
import { visible } from "./access.js";
import { fileColumns, linkedFile } from "./files.js";
import { files, links, messages, revisions } from "./schema.js";

async function versionsOf(db: Database | Transaction, id: string, visibility?: SQL) {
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
    .where(and(visibility, eq(messages.id, id)))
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

export function history(db: Database, guildId: string, channelId: string, id: string) {
  return versionsOf(db, id, visible(db, guildId, channelId));
}

export function readForIndex(db: Database, id: string) {
  return db.transaction(
    async (tx) => {
      const [post] = await tx
        .select({
          id: messages.id,
          guildId: messages.guildId,
          channelId: messages.channelId,
          author: messages.author,
          createdAt: messages.createdAt,
          deletedAt: messages.deletedAt,
          current: messages.current,
        })
        .from(messages)
        .where(eq(messages.id, id));
      if (!post) return { id, erased: true as const };
      const rows = await versionsOf(tx, id);
      if (!rows.some((v) => v.current)) throw Error("現在の版がありません");
      const versions = rows
        .sort((a, b) => a.revision - b.revision)
        .map(({ revision, at, content, attachments }) => ({
          revision,
          at,
          content,
          files: attachments,
        }));
      return { ...post, versions };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
