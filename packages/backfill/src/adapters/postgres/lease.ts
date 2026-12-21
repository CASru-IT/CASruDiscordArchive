import type { Database, Transaction } from "@casru/db";
import { and, asc, eq, exists, inArray, isNull, notExists, sql } from "drizzle-orm";
import { jobs, targets } from "./schema.js";

export type Lease = { jobId: string; generation: number };
export class Expired extends Error {}
const deadline = sql`clock_timestamp()+interval '60 seconds'`;

export function claim(db: Database) {
  return db.transaction(async (tx) => {
    const pending = (states: (typeof targets.$inferSelect.state)[]) =>
      tx
        .select({ id: targets.jobId })
        .from(targets)
        .where(and(eq(targets.jobId, jobs.id), inArray(targets.state, states)));
    const [job] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          isNull(jobs.leaseUntil),
          exists(pending(["queued"])),
          notExists(pending(["running", "interrupted"])),
        ),
      )
      .orderBy(asc(jobs.requestedAt), jobs.id)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return;
    const [claimed] = await tx
      .update(jobs)
      .set({ generation: sql`${jobs.generation}+1`, leaseUntil: deadline })
      .where(eq(jobs.id, job.id))
      .returning({
        jobId: jobs.id,
        generation: jobs.generation,
        limit: jobs.limit,
        requestedAt: jobs.requestedAt,
      });
    return claimed;
  });
}
function current(lease: Lease) {
  return and(
    eq(jobs.id, lease.jobId),
    eq(jobs.generation, lease.generation),
    sql`${jobs.leaseUntil}>clock_timestamp()`,
  );
}
async function renew(db: Database | Transaction, lease: Lease, release = false) {
  const [row] = await db
    .update(jobs)
    .set({ leaseUntil: release ? null : deadline })
    .where(current(lease))
    .returning({ id: jobs.id });
  if (!row) throw new Expired();
}

// Lock first, then check again at commit. An expired writer rolls back the entire page.
export function guarded<T>(
  db: Database,
  lease: Lease,
  write: (tx: Transaction) => Promise<T>,
  release = false,
) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: jobs.id }).from(jobs).where(current(lease)).for("update");
    if (!row) throw new Expired();
    const result = await write(tx);
    await renew(tx, lease, release);
    return result;
  });
}

export function heartbeat(db: Database, lease: Lease) {
  let renewing = false;
  const timer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void renew(db, lease)
      .catch(() => clearInterval(timer))
      .finally(() => {
        renewing = false;
      });
  }, 20000);
  timer.unref();
  return () => clearInterval(timer);
}
