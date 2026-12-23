import type { Database, Transaction } from "@casru/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  type JobProgress,
  periodPercent,
  progress,
  type Resume,
  type TargetProgress,
} from "../../application/progress.js";
import { jobs, targets } from "./schema.js";

// Read job and target state in one snapshot. A GET never claims or resumes work.
export async function listJobs(db: Database | Transaction, id?: string): Promise<JobProgress[]> {
  const rows = await db
    .select({
      id: jobs.id,
      requestedAt: jobs.requestedAt,
      limit: jobs.limit,
      lease: sql<
        "free" | "active" | "expired"
      >`case when ${jobs.leaseUntil} is null then 'free' when ${jobs.leaseUntil}>statement_timestamp() then 'active' else 'expired' end`,
      guildId: targets.guildId,
      channelId: targets.channelId,
      state: targets.state,
      reason: targets.reason,
      scanned: targets.scanned,
      before: targets.before,
      added: targets.added,
    })
    .from(jobs)
    .innerJoin(targets, eq(jobs.id, targets.jobId))
    .where(id ? eq(jobs.id, id) : undefined)
    .orderBy(desc(jobs.requestedAt), jobs.id, targets.guildId, targets.channelId);
  const groups = new Map<
    string,
    {
      id: string;
      requestedAt: string;
      limit: number | null;
      lease: (typeof rows)[number]["lease"];
      targets: TargetProgress[];
    }
  >();
  for (const { id, requestedAt, limit, lease, before, ...target } of rows) {
    let group = groups.get(id);
    if (!group) {
      group = { id, requestedAt: requestedAt.toISOString(), limit, lease, targets: [] };
      groups.set(id, group);
    }
    group.targets.push({
      ...target,
      periodPercent: periodPercent(requestedAt, target.channelId, before, target.reason),
    });
  }
  return [...groups.values()].map(({ lease, targets, ...input }) => ({
    ...input,
    ...progress(targets, lease),
  }));
}

export function resumeJob(db: Database, id: string): Promise<Resume> {
  return db.transaction(async (tx) => {
    const [job] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id)).for("update");
    if (!job) return "missing";
    const [latest] = await listJobs(tx, id);
    if (latest?.state !== "interrupted") return "conflict";
    await tx
      .update(jobs)
      .set({ generation: sql`${jobs.generation}+1`, leaseUntil: null })
      .where(eq(jobs.id, id));
    await tx
      .update(targets)
      .set({ state: "queued", reason: null })
      .where(and(eq(targets.jobId, id), inArray(targets.state, ["running", "interrupted"])));
    return job;
  });
}
