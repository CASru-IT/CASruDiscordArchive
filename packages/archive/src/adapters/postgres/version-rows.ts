import type { Database, Transaction } from "@casru/db";
import { and, asc, desc, eq, type SQL, sql } from "drizzle-orm";
import type { ExportRecord } from "../../application/export.js";
import { fileColumns, linkedFile } from "./files.js";
import { files, links, messages, revisions } from "./schema.js";

// One statement sees one snapshot, so versions and attachments always match the post.
export async function readVersions(
  db: Database | Transaction,
  id: string,
  visibility?: SQL,
  order: "asc" | "desc" = "asc",
): Promise<ExportRecord | undefined> {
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
        extra: messages.extra,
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
    .where(and(eq(messages.id, id), visibility))
    .orderBy(
      order === "asc" ? asc(revisions.at) : desc(revisions.at),
      order === "asc" ? asc(revisions.revision) : desc(revisions.revision),
      files.id,
    );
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
