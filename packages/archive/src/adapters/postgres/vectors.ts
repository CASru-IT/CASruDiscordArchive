import { createHash } from "node:crypto";
import type { Database, Transaction } from "@casru/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { visible } from "./access.js";
import {
  erasures,
  files,
  links,
  messages,
  revisions,
  vectorCaptions,
  vectorRefs,
  vectorRemovals,
  vectorUnits,
  vectorUpdates,
} from "./schema.js";

type Place = { guildId: string; channelId: string };
// Bind one parameter even when a rebuild touches more than 65,535 rows.
const unitIds = (ids: string[]) =>
  sql`select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid`;
type Unit = typeof vectorUnits.$inferSelect;
type Space = Pick<Unit, "kind" | "profile" | "dimensions">;
type Ref = typeof vectorRefs.$inferSelect;
type Target = Space & { id: string };
type SearchSource = Awaited<ReturnType<typeof sources>>[number];
export type VectorSource = Omit<SearchSource, "author" | "edited">;
export type VectorPlan = Space & {
  inputHash?: string;
  refs: { source: VectorSource; role: Ref["role"]; attachmentId?: string }[];
  caption?: string;
  captionProfile?: string;
};

async function sources(db: Database | Transaction, place: Place, ids?: string[]) {
  const rows = await db
    .select({
      id: messages.id,
      generation: messages.generation,
      author: messages.author,
      edited: sql<boolean>`${messages.current} > 1 OR ${revisions.at} <> ${messages.createdAt}`,
      inputAt: messages.inputAt,
      guildId: messages.guildId,
      channelId: messages.channelId,
      createdAt: messages.createdAt,
      deletedAt: messages.deletedAt,
      reference: messages.reference,
      current: messages.current,
      revision: revisions.revision,
      content: revisions.content,
      file: {
        id: files.id,
        status: files.status,
        key: files.key,
        name: files.name,
        size: files.size,
      },
    })
    .from(messages)
    .innerJoin(
      revisions,
      and(eq(revisions.id, messages.id), eq(revisions.revision, messages.current)),
    )
    .leftJoin(links, and(eq(links.messageId, messages.id), eq(links.revision, messages.current)))
    .leftJoin(files, and(eq(files.messageId, messages.id), eq(files.id, links.fileId)))
    .where(
      and(
        visible(db, place.guildId, place.channelId),
        // Expand the ID list once, even before PostgreSQL has statistics for a bulk import.
        ids
          ? sql`${messages.id} = any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`
          : undefined,
      ),
    )
    .orderBy(messages.createdAt, messages.id, files.id);
  type File = NonNullable<(typeof rows)[number]["file"]>;
  const grouped = new Map<string, Omit<(typeof rows)[number], "file"> & { attachments: File[] }>();
  for (const { file, ...row } of rows) {
    const item = grouped.get(row.id) ?? { ...row, attachments: [] as File[] };
    if (file) item.attachments.push(file);
    grouped.set(row.id, item);
  }
  return Array.from(grouped.values(), (post) => {
    // Discord deletion changes display state, not the saved embedding input.
    const { deletedAt, inputAt, author, edited, ...input } = post;
    return {
      ...input,
      author,
      edited,
      deletedAt,
      inputAt,
      fingerprint: createHash("sha256").update(JSON.stringify(input)).digest("hex"),
    };
  });
}

// Keep the fan-out inside PostgreSQL even for a frequently quoted message.
async function discard(tx: Transaction, condition: ReturnType<typeof sql>) {
  await tx.execute(sql`
    WITH victims AS (
      SELECT id FROM vector_units WHERE ${condition} ORDER BY id FOR UPDATE
    ), removed AS (
      DELETE FROM vector_units WHERE id IN (SELECT id FROM victims)
      RETURNING id, kind, dimensions, profile
    )
    INSERT INTO vector_removals (id,kind,dimensions,profile)
    SELECT id,kind,dimensions,profile FROM removed
  `);
}
async function retireVectors(tx: Transaction, ids: string[]) {
  if (ids.length) await discard(tx, sql`id in (${unitIds(ids)})`);
}

async function related(db: Transaction | Database, messageId: string) {
  return db.select().from(vectorRefs).where(eq(vectorRefs.messageId, messageId));
}
// The two-int advisory namespace is disjoint from the bigint lock used by
// ingestion. Only erasure and vector writes need to exclude each other.
export function lockVectorSource(tx: Transaction, id: string) {
  return tx.execute(sql`select pg_advisory_xact_lock(219, hashtext(${id}))`);
}
export async function eraseVectors(tx: Transaction, messageId: string) {
  await discard(tx, sql`id IN (SELECT unit_id FROM vector_refs WHERE message_id=${messageId})`);
}

function matches(ref: Ref, post: VectorSource | undefined) {
  return (
    post?.generation === ref.generation &&
    post.current === ref.revision &&
    post.fingerprint === ref.fingerprint
  );
}

async function stage(tx: Transaction, plan: VectorPlan) {
  const first = plan.refs[0]?.source;
  if (
    !first ||
    !Number.isSafeInteger(plan.dimensions) ||
    plan.dimensions < 1 ||
    !/^[0-9a-f]{64}$/.test(plan.profile)
  )
    return;
  const image = plan.kind === "image";
  if (
    image
      ? plan.refs.length !== 1 || plan.refs[0]?.role !== "image"
      : plan.refs.length < 2 ||
        plan.refs.some((r) => r.role === "image") ||
        !plan.refs.some((r) => r.role === "primary")
  )
    return;
  if (plan.caption !== undefined && (!image || !plan.caption.trim() || !plan.captionProfile))
    return;
  const ids = plan.refs.map((r) => r.source.id).sort();
  if (new Set(ids).size !== ids.length) return;
  // Acquire every owner's erasure lock in a common order. No model or index I/O here.
  for (const id of ids) await lockVectorSource(tx, id);
  const current = new Map((await sources(tx, first, ids)).map((p) => [p.id, p]));
  const refs = [];
  for (const [position, { source, role, attachmentId }] of plan.refs.entries()) {
    const post = current.get(source.id);
    if (
      !post ||
      post.fingerprint !== source.fingerprint ||
      post.generation !== source.generation ||
      post.current !== source.current
    )
      return;
    const saved = post.attachments.filter((a) => a.status === "saved" && a.key).map((a) => a.id);
    if (image && (!attachmentId || !saved.includes(attachmentId))) return;
    refs.push({
      position,
      role,
      messageId: post.id,
      generation: post.generation,
      revision: post.current,
      fingerprint: post.fingerprint,
      attachments: image && attachmentId ? [attachmentId] : saved,
    });
  }
  const [row] = await tx
    .insert(vectorUnits)
    .values({
      guildId: first.guildId,
      channelId: first.channelId,
      kind: plan.kind,
      profile: plan.profile,
      dimensions: plan.dimensions,
      caption: plan.caption ?? null,
      captionProfile: plan.captionProfile ?? null,
      inputHash: plan.inputHash ?? null,
    })
    .returning();
  if (!row) throw Error("生成物を登録できません");
  for (let i = 0; i < refs.length; i += 1000) {
    await tx
      .insert(vectorRefs)
      .values(refs.slice(i, i + 1000).map((r) => ({ ...r, unitId: row.id })));
  }
  return row;
}

async function publish(tx: Transaction, id: string) {
  const [unit] = await tx.select().from(vectorUnits).where(eq(vectorUnits.id, id));
  if (!unit) return false;
  const refs = await tx.select().from(vectorRefs).where(eq(vectorRefs.unitId, id));
  const ids = refs.map((x) => x.messageId).sort();
  for (const key of ids) await lockVectorSource(tx, key);
  const current = new Map((await sources(tx, unit, ids)).map((p) => [p.id, p]));
  if (!refs.length || !refs.every((r) => matches(r, current.get(r.messageId)))) {
    await retireVectors(tx, [id]);
    return false;
  }
  const rows = await tx
    .update(vectorUnits)
    .set({ ready: true })
    .where(eq(vectorUnits.id, id))
    .returning({ id: vectorUnits.id });
  return rows.length === 1;
}

function published(place: Place, space: Space) {
  return and(
    eq(vectorUnits.guildId, place.guildId),
    eq(vectorUnits.channelId, place.channelId),
    eq(vectorUnits.kind, space.kind),
    eq(vectorUnits.profile, space.profile),
    eq(vectorUnits.dimensions, space.dimensions),
    eq(vectorUnits.ready, true),
  );
}

async function ready(
  tx: Transaction,
  place: Place,
  space: Space,
  ids?: string[],
  current = new Map<string, SearchSource>(),
  primary?: string[],
) {
  const units = await tx
    .select()
    .from(vectorUnits)
    .where(
      and(
        published(place, space),
        ids ? sql`${vectorUnits.id} = any(array(${unitIds(ids)}))` : undefined,
        primary
          ? sql`${vectorUnits.id} = any(array(
          select unit_id from vector_refs where role='primary'
          and message_id = any(array(select jsonb_array_elements_text(${JSON.stringify(primary)}::jsonb)))
        ))`
          : undefined,
      ),
    );
  const refs = new Map<string, Ref[]>();
  if (!units.length) return [];
  for (const row of await tx
    .select()
    .from(vectorRefs)
    .where(sql`${vectorRefs.unitId} = any(array(${unitIds(units.map((x) => x.id))}))`)
    .orderBy(asc(vectorRefs.position))) {
    const list = refs.get(row.unitId) ?? [];
    list.push(row);
    refs.set(row.unitId, list);
  }
  const keys = new Set(Array.from(refs.values()).flatMap((rows) => rows.map((r) => r.messageId)));
  for (const post of await sources(tx, place, [...keys])) current.set(post.id, post);
  return units.flatMap((unit) => {
    const list = refs.get(unit.id);
    return list?.length && list.every((r) => matches(r, current.get(r.messageId)))
      ? [{ ...unit, refs: list }]
      : [];
  });
}

export function vectorStore(db: Database) {
  type Guard = (tx: Transaction) => Promise<void>;
  function guarded<T>(work: (tx: Transaction) => Promise<T>, guard?: Guard) {
    return db.transaction(async (tx) => {
      const result = await work(tx);
      await guard?.(tx);
      return result;
    });
  }
  return {
    async pending(places: Place[], kind: "image" | "conversation") {
      if (!places.length) return false;
      const rows = await db
        .select({ state: vectorUpdates.state })
        .from(vectorUpdates)
        .where(
          sql`${vectorUpdates.channelId} in (select jsonb_array_elements_text(${JSON.stringify(places.map((p) => p.channelId))}::jsonb))`,
        );
      return rows.some((r) =>
        r.state.some(
          (u) =>
            (u.primary.length === 0) === (kind === "image") &&
            ["waiting", "running", "manual"].includes(u.state),
        ),
      );
    },
    async erasureCount() {
      const [row] = await db
        .select({ count: erasures.count })
        .from(erasures)
        .where(eq(erasures.id, 1));
      return row?.count ?? 0n;
    },
    sources: (place: Place, ids?: string[]) => sources(db, place, ids),
    related: (id: string) => related(db, id),
    stage: (plan: VectorPlan, guard?: Guard) => guarded((tx) => stage(tx, plan), guard),
    publish: (id: string, guard?: Guard) => guarded((tx) => publish(tx, id), guard),
    retire: (ids: string[], guard?: Guard) => guarded((tx) => retireVectors(tx, ids), guard),
    inventory: (place: Place & { upper: string }) =>
      db
        .select({
          id: vectorUnits.id,
          ready: vectorUnits.ready,
          profile: vectorUnits.profile,
          kind: vectorUnits.kind,
        })
        .from(vectorUnits)
        .where(
          and(
            eq(vectorUnits.guildId, place.guildId),
            eq(vectorUnits.channelId, place.channelId),
            sql`not exists (select 1 from vector_refs r where r.unit_id=${vectorUnits.id}
            and r.message_id::numeric > ${place.upper}::numeric)`,
          ),
        ),
    async captions(place: Place, profile: string) {
      return (
        await db
          .select({ entry: vectorCaptions })
          .from(vectorCaptions)
          .innerJoin(messages, eq(messages.id, vectorCaptions.messageId))
          .where(
            and(visible(db, place.guildId, place.channelId), eq(vectorCaptions.profile, profile)),
          )
      ).map((row) => row.entry);
    },
    saveCaption(
      source: VectorSource,
      attachmentId: string,
      profile: string,
      caption: string,
      guard: Guard,
    ) {
      return guarded(async (tx) => {
        await lockVectorSource(tx, source.id);
        const [current] = await sources(tx, source, [source.id]);
        if (
          current?.fingerprint !== source.fingerprint ||
          !current.attachments.some((a) => a.id === attachmentId && a.status === "saved" && a.key)
        )
          return false;
        const entry = {
          messageId: source.id,
          attachmentId,
          fingerprint: source.fingerprint,
          profile,
          caption,
        };
        await tx
          .insert(vectorCaptions)
          .values(entry)
          .onConflictDoUpdate({
            target: [vectorCaptions.messageId, vectorCaptions.attachmentId],
            set: entry,
          });
        return true;
      }, guard);
    },
    async candidateIds(place: Place, space: Space) {
      const rows = await db
        .select({ id: vectorUnits.id })
        .from(vectorUnits)
        .where(published(place, space));
      return rows.map((r) => r.id);
    },
    candidates: (place: Place, space: Space, ids: string[], primary?: string[]) =>
      db.transaction(
        async (tx) => {
          const posts = new Map<string, SearchSource>();
          const units = await ready(tx, place, space, ids, posts, primary);
          return units.map(({ id, refs }) => ({
            id,
            refs: refs.map((ref) => {
              const source = posts.get(ref.messageId);
              if (!source) throw Error("生成元が見つかりません");
              const { id, author, content, createdAt, deletedAt, edited, attachments } = source;
              return {
                role: ref.role,
                attachmentId: ref.role === "image" ? ref.attachments[0] : undefined,
                post: {
                  ...place,
                  id,
                  author,
                  content,
                  createdAt,
                  deletedAt,
                  edited,
                  files: attachments.map(({ id, name, size }) => ({ id, name, size })),
                },
              };
            }),
          }));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    ready: (place: Place, space: Space, ids?: string[]) =>
      db.transaction((tx) => ready(tx, place, space, ids), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      }),
    async flush(remove: (row: Target) => Promise<void>, retrySeconds = 0) {
      const batch = await db
        .select()
        .from(vectorRemovals)
        .where(sql`${vectorRemovals.next}<=now()`)
        .orderBy(vectorRemovals.next)
        .limit(retrySeconds ? 4 : 50);
      let failed = 0;
      async function processRow(row: Target) {
        try {
          await remove(row);
          await db.delete(vectorRemovals).where(eq(vectorRemovals.id, row.id));
        } catch {
          failed++;
          await db
            .update(vectorRemovals)
            .set({ next: sql`clock_timestamp() + ${retrySeconds} * interval '1 second'` })
            .where(eq(vectorRemovals.id, row.id));
        }
      }
      for (let offset = 0; offset < batch.length; offset += 4)
        await Promise.all(batch.slice(offset, offset + 4).map(processRow));
      if (failed) throw Error(`ベクトル消去の再試行が必要です (${failed}/${batch.length})`);
      return batch.length;
    },
  };
}

// Use the same publication and source checks as search, including other posts in a window.
export async function vectorMarks(db: Database, ids: string[], spaces: Space[]) {
  const marks = new Map<string, { conversation: boolean; images: string[] }>();
  if (!ids.length || !spaces.length) return marks;
  const wanted = new Set(ids);
  return db.transaction(
    async (tx) => {
      const rows = await tx
        .selectDistinct({
          guildId: vectorUnits.guildId,
          channelId: vectorUnits.channelId,
          kind: vectorUnits.kind,
          id: vectorUnits.id,
        })
        .from(vectorRefs)
        .innerJoin(vectorUnits, eq(vectorUnits.id, vectorRefs.unitId))
        .where(
          and(
            eq(vectorUnits.ready, true),
            sql`${vectorRefs.role} <> 'reply'`,
            sql`${vectorRefs.messageId} = any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`,
          ),
        );
      const groups = new Map<string, { place: Place; space: Space; ids: string[] }>();
      for (const { id, kind, guildId, channelId } of rows) {
        const space = spaces.find((s) => s.kind === kind);
        if (!space) continue;
        const key = JSON.stringify([guildId, channelId, kind]);
        const group = groups.get(key) ?? {
          place: { guildId, channelId },
          space,
          ids: [] as string[],
        };
        group.ids.push(id);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        for (const unit of await ready(tx, group.place, group.space, group.ids)) {
          for (const { messageId, role, attachments } of unit.refs) {
            if (!wanted.has(messageId) || role === "reply") continue;
            const mark = marks.get(messageId) ?? { conversation: false, images: [] as string[] };
            if (role === "primary") mark.conversation = true;
            else for (const id of attachments) if (!mark.images.includes(id)) mark.images.push(id);
            marks.set(messageId, mark);
          }
        }
      }
      return marks;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
