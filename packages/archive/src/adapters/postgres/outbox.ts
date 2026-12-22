import type { Database } from "@casru/db";
import { and, eq, sql } from "drizzle-orm";
import { outbox } from "./schema.js";

type Claim = { id: string; sequence: bigint; lease: string };
type Failure = NonNullable<typeof outbox.$inferSelect.lastFailure>;

// A single statement commits the lease before any remote call. Keep the database's
// microsecond precision when returning the expiry to a retrying consumer.
export async function claimIndex(db: Database): Promise<Claim | undefined> {
  const [row] = await db.execute<{ id: string; sequence: string; lease: string }>(sql`
  WITH ready AS (
    SELECT sequence FROM search_outbox
    WHERE next_attempt <= now()
    ORDER BY next_attempt, sequence
    LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE search_outbox AS job
  SET next_attempt=clock_timestamp()+interval '60 seconds', attempts=attempts+1
  FROM ready WHERE job.sequence=ready.sequence
  RETURNING job.message_id AS id,job.sequence::text AS sequence,job.next_attempt::text AS lease
`);
  if (row) return { ...row, sequence: BigInt(row.sequence) };
}

export async function retryIndex(db: Database, job: Claim, stage: Failure) {
  await db
    .update(outbox)
    .set({
      lastFailure: stage,
      next: sql`now() + interval '1 second' * least(300, power(2, least(9, ${outbox.attempts}-1)))`,
    })
    .where(and(eq(outbox.sequence, job.sequence), sql`${outbox.next} = ${job.lease}::timestamptz`));
}

// A successful write covers this sequence even if its lease expired. Later edits have their own rows.
export async function completeIndex(db: Database, sequence: bigint) {
  await db.delete(outbox).where(eq(outbox.sequence, sequence));
}
