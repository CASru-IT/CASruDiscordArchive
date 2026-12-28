import type { Transaction } from "@casru/db";
import { and, desc, eq, gt, lte, max, or, sql } from "drizzle-orm";
import type { IncomingFile, Transfer } from "../../application/transfer.js";
import type { Observation } from "../../domain/observation.js";
import { reserveFiles } from "./files.js";
import { links, messages, revisions } from "./schema.js";

type Version = { at: Date; content: string; revision: number; ids: string[] };

// Only observations at or before this edit can fill omitted fields.
async function preceding(tx: Transaction, id: string, at: Date) {
  const nearest = tx
    .select({ at: max(revisions.at) })
    .from(revisions)
    .where(and(eq(revisions.id, id), lte(revisions.at, at)));
  const rows = await tx
    .select({
      at: revisions.at,
      revision: revisions.revision,
      content: revisions.content,
      file: links.fileId,
    })
    .from(revisions)
    .leftJoin(links, and(eq(links.messageId, revisions.id), eq(links.revision, revisions.revision)))
    .where(and(eq(revisions.id, id), eq(revisions.at, nearest)))
    .orderBy(desc(revisions.at), desc(revisions.revision), links.fileId);
  const candidates = new Map<number, Version>();
  for (const { at, content, revision, file } of rows) {
    const entry = candidates.get(revision) ?? { at, content, revision, ids: [] as string[] };
    if (file) entry.ids.push(file);
    candidates.set(revision, entry);
  }
  return [...candidates.values()];
}

async function attach(tx: Transaction, id: string, revision: number, ids: string[]) {
  if (ids.length)
    await tx.insert(links).values(ids.map((fileId) => ({ messageId: id, revision, fileId })));
}

// A late partial update fills only fields omitted by subsequent observations.
// Stop at the next explicit value of each field, including empty strings or lists.
async function carryForward(tx: Transaction, id: string, at: Date, content: string, ids: string[]) {
  const later = await tx
    .select({
      revision: revisions.revision,
      body: revisions.inheritContent,
      files: revisions.inheritFiles,
    })
    .from(revisions)
    .where(and(eq(revisions.id, id), gt(revisions.at, at)))
    .orderBy(revisions.at, revisions.revision);
  let body = true,
    files = true;
  for (const next of later) {
    body = body && next.body;
    files = files && next.files;
    if (!body && !files) break;
    if (body || files)
      await tx
        .update(messages)
        .set({ inputAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(messages.id, id),
            eq(messages.current, next.revision),
            sql`((${body} and exists(select 1 from message_revisions where message_id=${id} and revision=${next.revision} and content is distinct from ${content})) or
      (${files} and array(select ${links.fileId} from ${links} where ${links.messageId}=${id} and ${links.revision}=${next.revision} order by ${links.fileId}) is distinct from array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) order by 1)))`,
          ),
        );
    if (body)
      await tx
        .update(revisions)
        .set({ content })
        .where(and(eq(revisions.id, id), eq(revisions.revision, next.revision)));
    if (files) {
      await tx.delete(links).where(and(eq(links.messageId, id), eq(links.revision, next.revision)));
      await attach(tx, id, next.revision, ids);
    }
  }
}

export async function appendVersion(
  tx: Transaction,
  event: Exclude<Observation<IncomingFile>, { kind: "delete" | "react" | "preview" }>,
  initial: boolean,
  manual: boolean,
  transfers: Transfer[],
) {
  const { id } = event;
  const at = new Date(event.kind === "edit" ? event.editedAt : (event.editedAt ?? event.createdAt));
  const previous = initial ? [] : await preceding(tx, id, at);
  const content = event.content ?? previous[0]?.content;
  if (content === undefined) return "skipped";
  const supplied = event.attachments;
  const ids = supplied?.map((f) => f.id).sort() ?? previous[0]?.ids ?? [];
  const same = previous.find(
    (v) =>
      v.at.getTime() === at.getTime() &&
      v.content === content &&
      v.ids.length === ids.length &&
      v.ids.every((file, i) => ids[i] === file),
  );
  transfers.push(...(await reserveFiles(tx, id, supplied ?? [], manual)));
  if (same) {
    // A later full fetch is evidence even if the inferred values happen to match.
    if (!initial && (event.content !== undefined || supplied !== undefined))
      await tx
        .update(revisions)
        .set({
          ...(event.content !== undefined ? { inheritContent: false } : {}),
          ...(supplied !== undefined ? { inheritFiles: false } : {}),
        })
        .where(
          and(
            eq(revisions.id, id),
            eq(revisions.revision, same.revision),
            or(eq(revisions.inheritContent, true), eq(revisions.inheritFiles, true)),
          ),
        );
    return "existing";
  }
  const [last] = initial
    ? []
    : await tx
        .select({ at: max(revisions.at), n: max(revisions.revision) })
        .from(revisions)
        .where(eq(revisions.id, id));
  const revision = (last?.n ?? 0) + 1;
  await tx.insert(revisions).values({
    id,
    revision,
    at,
    content,
    inheritContent: event.content === undefined,
    inheritFiles: supplied === undefined && event.kind === "edit",
  });
  await attach(tx, id, revision, ids);
  if (last?.at && at < last.at) await carryForward(tx, id, at, content, ids);
  if (last?.at && at >= last.at)
    await tx
      .update(messages)
      .set({ current: revision, inputAt: sql`clock_timestamp()` })
      .where(eq(messages.id, id));
  return initial ? "new" : "revision";
}
