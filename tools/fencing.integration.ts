import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { persist } from "@casru/archive/postgres";
import type { Post } from "@casru/backfill";
import { listJobs, requestJob, resumeJob, runNext, type Services } from "@casru/backfill/postgres";
import { connect } from "@casru/db";
import { addThreads, enable, readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect();
const guildId = "3",
  channelId = "303";
const post = (id: number): Post => ({
  guildId,
  channelId,
  id: String(id),
  author: "合成",
  kind: "create",
  createdAt: "2015-01-01T00:00:00.000Z",
  reference: null,
  content: "記録",
});
const request = async (limit: number) => {
  const requestId = randomUUID();
  assert.deepEqual(
    await requestJob(db, readGuild, {
      requestId,
      selection: [{ guildId, nodeId: channelId }],
      limit,
    }),
    { id: requestId },
  );
  return requestId;
};
const inspect = async (id: string) => (await listJobs(db)).find((job) => job.id === id);
const services = (page: Services["source"]["page"]): Services => ({
  readGuild,
  addThreads,
  source: { page, threads: async () => [], readable: () => true },
  save: (tx, event, guild) => persist(tx, event, "manual", async () => guild),
  finish: async () => {},
});
const expire = async (id: string) =>
  sql`update backup_jobs set lease_until=clock_timestamp()-interval '1 second' where id=${id}`;
const count = async () =>
  (await sql`select id from messages where channel_id=${channelId} order by id`).map((r) => r.id);
try {
  await enable(db, guildId, true);
  // A fetched page cannot be published after the lease expires, even before a new owner takes over.
  const between = await request(1);
  await sql`update backup_jobs set generation=1, lease_until=clock_timestamp()-interval '1 second' where id=${between}`;
  assert.equal((await inspect(between))?.state, "interrupted");
  assert.equal(
    await runNext(
      db,
      services(async () => [post(9010)]),
    ),
    false,
  );
  assert.deepEqual(await resumeJob(db, between), { id: between });
  assert.equal(
    Number((await sql`select generation from backup_jobs where id=${between}`)[0]?.generation),
    2,
  );
  await runNext(
    db,
    services(async () => []),
  );
  assert.equal((await inspect(between))?.state, "completed");
  const id = await request(1);
  await runNext(
    db,
    services(async () => {
      await expire(id);
      return [post(9001)];
    }),
  );
  assert.equal((await inspect(id))?.state, "interrupted");
  assert.deepEqual(await count(), []);
  assert.deepEqual(await resumeJob(db, id), { id });
  const barrier = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  const waiting = barrier();
  const deliver = barrier();
  const stale = runNext(
    db,
    services(async () => {
      waiting.resolve();
      await deliver.promise;
      return [post(9002)];
    }),
  );
  await Promise.race([
    waiting.promise,
    stale.then(() => {
      throw Error("旧世代の取得が始まりません");
    }),
  ]);
  await expire(id);
  assert.deepEqual(await resumeJob(db, id), { id });
  await runNext(
    db,
    services(async () => {
      const lease = async () =>
        String((await sql`select lease_until::text as v from backup_jobs where id=${id}`)[0]?.v);
      const fresh = await lease();
      deliver.resolve();
      await stale;
      assert.equal(await lease(), fresh);
      assert.deepEqual(await count(), []);
      assert.equal((await inspect(id))?.state, "running");
      return [post(9003)];
    }),
  );
  assert.equal((await inspect(id))?.state, "completed");
  assert.deepEqual(await count(), ["9003"]);

  // A full page can add just one message. A later ban is checked again after resume.
  await sql`insert into blocked_messages (guild_id,message_id) select ${guildId},i::text from generate_series(7901,7999) as i`;
  const second = await request(2);
  const firstPage = Array.from({ length: 100 }, (_, i) => post(8000 - i));
  let calls = 0;
  await runNext(
    db,
    services(async () => {
      if (calls++ === 0) return firstPage;
      throw Error("合成の通信中断");
    }),
  );
  const paused = await inspect(second);
  assert.equal(paused?.state, "interrupted");
  assert.equal(paused?.targets[0]?.added, 1);
  assert.equal(
    await runNext(
      db,
      services(async () => []),
    ),
    false,
  );
  await sql`insert into blocked_messages (guild_id,message_id) values (${guildId},'7900')`;
  assert.deepEqual(await resumeJob(db, second), { id: second });
  await runNext(
    db,
    services(async (_, before) => {
      assert.equal(before, "7901");
      return [post(7900), post(7899), post(7898)];
    }),
  );
  const done = await inspect(second);
  assert.equal(done?.state, "completed");
  assert.equal(done?.targets[0]?.scanned, 102);
  assert.equal(done?.targets[0]?.added, 2);
  assert.deepEqual(await count(), ["7899", "8000", "9003"]);
} finally {
  await sql.end();
}
