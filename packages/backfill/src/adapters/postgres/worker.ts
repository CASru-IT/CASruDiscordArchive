import type { Transfer } from "@casru/archive";
import type { Database, Transaction } from "@casru/db";
import { decide, type Guild } from "@casru/scope";
import { and, eq } from "drizzle-orm";
import {
  consume,
  firstBefore,
  HistoryDenied,
  type HistorySource,
  type PageCursor,
  type Place,
  type Post,
  type Reason,
  type Thread,
} from "../../application/history.js";
import { claim, Expired, guarded, heartbeat, type Lease } from "./lease.js";
import { targets } from "./schema.js";

export type Services = {
  canFetch?: () => boolean;
  source: HistorySource;
  readGuild(tx: Transaction, id: string, lock?: "update" | "share"): Promise<Guild | undefined>;
  addThreads(tx: Transaction, guildId: string, parentId: string, threads: Thread[]): Promise<void>;
  save(
    tx: Transaction,
    event: Post,
    guild: Guild,
  ): Promise<{ status: string; transfers: Transfer[] }>;
  finish(transfers: Transfer[]): Promise<void>;
};
type Work = Place & Lease & { limit: number | null; cursor: PageCursor };
function key(work: Place & { jobId: string }) {
  return and(
    eq(targets.jobId, work.jobId),
    eq(targets.guildId, work.guildId),
    eq(targets.channelId, work.channelId),
  );
}

async function takeTarget(
  tx: Transaction,
  job: Lease & { requestedAt: Date; limit: number | null },
): Promise<Work | undefined> {
  const [row] = await tx
    .select()
    .from(targets)
    .where(and(eq(targets.jobId, job.jobId), eq(targets.state, "queued")))
    .orderBy(targets.guildId, targets.channelId)
    .limit(1)
    .for("update");
  if (!row) return;
  const before = row.before ?? firstBefore(job.requestedAt);
  await tx.update(targets).set({ state: "running", before }).where(key(row));
  const { jobId, guildId, channelId, scanned, added } = row;
  return {
    jobId,
    guildId,
    channelId,
    generation: job.generation,
    limit: job.limit,
    cursor: { before, scanned, added },
  };
}
async function stop(db: Transaction, work: Work, reason: Reason) {
  await db
    .update(targets)
    .set({ state: reason === "interrupted" ? "interrupted" : "skipped", reason })
    .where(and(key(work), eq(targets.state, "running")));
}
async function check(tx: Transaction, work: Work, services: Services, adding = false) {
  if (services.canFetch && !services.canFetch()) throw Error("手動取得を中断します");
  const guild = await services.readGuild(tx, work.guildId, adding ? "update" : "share");
  const decision = guild ? decide(guild, work.channelId) : "unknown";
  if (decision !== "included") {
    await stop(tx, work, decision);
    return;
  }
  if (!services.source.readable(work)) {
    await stop(tx, work, "denied");
    return;
  }
  return guild;
}

async function discoverThreads(db: Database, services: Services, work: Work) {
  const threads = await services.source.threads(work);
  if (!threads.length) return true;
  return guarded(db, work, async (tx) => {
    const guild = await check(tx, work, services, true);
    if (!guild) return false;
    const known = new Map(guild.nodes.map((n) => [n.id, n]));
    const unique = new Map(threads.map((t) => [t.id, t]));
    const fresh = [...unique.values()].filter((t) => !known.has(t.id));
    await services.addThreads(tx, guild.id, work.channelId, fresh);
    const rows = [...unique.keys()]
      .filter((id) => {
        const node = known.get(id);
        return !node || (node.kind === "thread" && node.parentId === work.channelId);
      })
      .map((channelId) => ({
        jobId: work.jobId,
        guildId: guild.id,
        channelId,
        state: "queued" as const,
      }));
    for (let i = 0; i < rows.length; i += 500)
      await tx
        .insert(targets)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing();
    return true;
  });
}

async function record(db: Database, services: Services, work: Work, posts: Post[]) {
  return guarded(db, work, async (tx) => {
    const guild = await check(tx, work, services);
    if (!guild) return;
    const transfers: Transfer[] = [];
    const next = await consume(
      work.cursor,
      work.limit,
      posts,
      () => services.source.readable(work),
      async (post) => {
        if (post.channelId !== work.channelId || post.guildId !== work.guildId)
          throw Error("取得元が一致しません");
        const saved = await services.save(tx, post, guild);
        transfers.push(...saved.transfers);
        return saved.status === "new";
      },
    );
    const state =
      next.reason === null ? "running" : next.reason === "denied" ? "skipped" : "completed";
    await tx
      .update(targets)
      .set({ ...next, state })
      .where(key(work));
    return { next, transfers };
  });
}

async function collect(db: Database, services: Services, work: Work) {
  let first = true;
  for (;;) {
    const guild = await guarded(db, work, (tx) => check(tx, work, services));
    if (!guild) return;
    if (
      first &&
      guild.nodes.find((n) => n.id === work.channelId)?.kind === "channel" &&
      !(await discoverThreads(db, services, work))
    )
      return;
    first = false;
    if (services.canFetch && !services.canFetch()) throw Error("手動取得を中断します");
    const page = await services.source.page(work, work.cursor.before);
    const result = await record(db, services, work, page);
    if (!result) return;
    await services.finish(result.transfers);
    if (result.next.reason) return;
    work.cursor = result.next;
  }
}

export async function runNext(db: Database, services: Services) {
  const lease = await claim(db);
  if (!lease) return false;
  const cancel = heartbeat(db, lease);
  try {
    for (;;) {
      const work = await guarded(db, lease, (tx) => takeTarget(tx, lease));
      if (!work) {
        await guarded(db, lease, async () => {}, true);
        break;
      }
      try {
        await collect(db, services, work);
      } catch (error) {
        if (error instanceof Expired) throw error;
        if (error instanceof HistoryDenied) {
          await guarded(db, lease, (tx) => stop(tx, work, "denied"));
          continue;
        }
        await guarded(db, lease, (tx) => stop(tx, work, "interrupted"), true);
        break;
      }
    }
  } catch (error) {
    if (!(error instanceof Expired)) throw error;
  } finally {
    cancel();
  }
  return true;
}
