import { strict as assert } from "node:assert";
import type { IncomingObservation } from "@casru/archive";
import * as archive from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";
import { sql as statement } from "drizzle-orm";
import { until } from "./until.integration.ts";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用です");
const { db, sql } = connect();
const guildId = "9500",
  channelId = "9501",
  id = "9502";
const post = { guildId, channelId, id };
const save = (event: IncomingObservation) =>
  db.transaction((tx) => archive.persist(tx, event, "manual", (g) => readGuild(tx, g)));
const remove = { remove: async () => {} };

async function snapshots() {
  await discover(db, {
    id: guildId,
    name: "試験",
    nodes: [{ id: channelId, name: "展示", kind: "channel", parentId: null, accessible: true }],
  });
  await enable(db, guildId, true);
  const at = (second: number) => new Date(Date.UTC(2026, 1, 1, 0, 0, second)).toISOString();
  const file = {
    id: "11",
    name: "展示.png",
    size: 3,
    open: async () => {
      throw Error("本文のみの試験");
    },
  };
  const first = {
    ...post,
    kind: "create" as const,
    createdAt: at(0),
    author: "合成",
    reference: null,
    content: "初稿",
    attachments: [file],
  };
  await save(first);
  await save({ ...post, kind: "edit", editedAt: at(2), attachments: [] });
  await save({ ...post, kind: "edit", editedAt: at(1), content: "修正" });
  await save({ ...post, kind: "delete" });
  const result = await archive.readForIndex(db, id);
  assert(!("erased" in result));
  assert(result.deletedAt);
  assert.equal(result.author, first.author);
  assert.equal(result.createdAt.toISOString(), at(0));
  assert.equal(result.current, 2);
  assert.deepEqual(
    result.versions.map((v) => [
      v.revision,
      v.at.toISOString(),
      v.content,
      v.files.map((f) => f.name),
    ]),
    [
      [1, at(0), "初稿", [file.name]],
      [2, at(2), "修正", []],
      [3, at(1), "修正", [file.name]],
    ],
  );
  for (const prevent of [false, true]) {
    if (prevent) await save(first);
    await archive.erase(db, remove, guildId, channelId, id, prevent);
    assert.deepEqual(await archive.readForIndex(db, id), { id, erased: true });
  }
  await sql`insert into messages(id,guild_id,channel_id,author,created_at) values ('9503',${guildId},${channelId},'試験',now())`;
  await assert.rejects(archive.readForIndex(db, "9503"), /版/);
  await sql`delete from messages where id='9503'`;
  console.log("OK: revisions, attachments, deletion, erasure, missing version");
}
async function delivery() {
  const sequence = 9007199254740993n;
  const state = async () =>
    (
      await sql`select attempts, next_attempt::text as lease, last_failure as stage from search_outbox where sequence=${sequence.toString()}`
    )[0];
  // Bracket the database's own clock, so the length is checked however slowly this runs.
  const setsNext = async <T>(seconds: number, act: () => Promise<T>) => {
    const clock = async () => (await sql`select clock_timestamp()::text as at`)[0]?.at as string;
    const from = await clock();
    const result = await act();
    const [row] =
      await sql`select next_attempt between ${from}::text::timestamptz + make_interval(secs => ${seconds}) and ${await clock()}::text::timestamptz + make_interval(secs => ${seconds}) as exact from search_outbox where sequence=${sequence.toString()}`;
    assert.equal(row?.exact, true, `次の時刻が${seconds}秒後ではない`);
    return result;
  };
  await sql`insert into search_outbox(sequence,message_id) values (${sequence.toString()},${id})`;
  const claims = await setsNext(60, () =>
    Promise.all([archive.claimIndex(db), archive.claimIndex(db)]),
  );
  const old = claims.find(Boolean);
  assert(old);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(old.sequence, sequence);
  assert.equal(old.id, id);
  assert.deepEqual(await state(), { attempts: 1, lease: old.lease, stage: null });
  await sql`update search_outbox set next_attempt=now()-interval '1 second' where sequence=${sequence.toString()}`;
  const current = await setsNext(60, () => archive.claimIndex(db));
  assert(current);
  assert.notEqual(current.lease, old.lease);
  await archive.retryIndex(db, old, "read");
  assert.deepEqual(await state(), {
    attempts: 2,
    lease: current.lease,
    stage: null,
  });
  await setsNext(2, () => archive.retryIndex(db, current, "write"));
  const failed = await state();
  assert.equal(failed?.stage, "write");
  assert.notEqual(failed.lease, current.lease);
  await sql`update search_outbox set next_attempt=now()+interval '1 hour' where sequence=${sequence.toString()}`;
  assert.equal(await archive.claimIndex(db), undefined);
  await sql`insert into search_outbox(message_id) values (${id})`;
  await archive.completeIndex(db, sequence);
  await archive.retryIndex(db, current, "read");
  assert.equal(await state(), undefined);
  const newer = await archive.claimIndex(db);
  assert(newer);
  assert.equal(newer.id, id);
  assert.notEqual(newer.sequence, sequence);
  await archive.completeIndex(db, newer.sequence);
  console.log("OK: competing consumers, lease expiry, retry, bigint, successor");
}
async function waitForBlock(pid: number, kind: string) {
  await until(async () => {
    const [row] =
      await sql`select exists(select from pg_locks where not granted and locktype=${kind} and ${pid}::int=any(pg_blocking_pids(pid))) as blocked`;
    return Boolean(row?.blocked);
  }, "ロックを待つ: " + kind);
}

async function races() {
  const target = { ...post, id: "9510" };
  const at = (s: number) => new Date(Date.UTC(2026, 2, 1, 0, 0, s)).toISOString();
  const { transfers } = await save({
    ...target,
    kind: "create",
    author: "合成",
    reference: null,
    content: "初版",
    createdAt: at(0),
    attachments: [
      {
        id: "21",
        name: "試験.txt",
        size: 1,
        open: async () =>
          (async function* () {
            yield Buffer.from("1");
          })(),
      },
    ],
  });
  let editing = 0n;
  async function duringEdit<T>(n: number, start: () => Promise<T>) {
    let pending: Promise<PromiseSettledResult<Awaited<T>>[]> | undefined;
    try {
      await db.transaction(async (tx) => {
        if (n === 1)
          await tx.execute(statement.raw("lock table message_revisions in access exclusive mode"));
        const [connection] = await tx.execute<{ pid: number }>(
          statement.raw("select pg_backend_pid() as pid"),
        );
        assert(connection);
        await archive.persist(
          tx,
          { ...target, kind: "edit", content: String(n), editedAt: at(n) },
          "manual",
          (g) => readGuild(tx, g),
        );
        const [row] = await tx.execute<{ sequence: string }>(
          statement`select max(sequence)::text as sequence from search_outbox where message_id=${target.id}`,
        );
        assert(row);
        editing = BigInt(row.sequence);
        pending = Promise.allSettled([start()]);
        await waitForBlock(connection.pid, n === 1 ? "relation" : "advisory");
      });
    } finally {
      await pending;
    }
    assert(pending);
    const [result] = await pending;
    assert(result);
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }
  const read = () => archive.readForIndex(db, target.id);
  const before = await duringEdit(1, read),
    after = await read();
  assert(!("erased" in before) && !("erased" in after));
  assert.deepEqual(
    [before.current, before.versions.length, after.current, after.versions.length],
    [1, 1, 2, 2],
  );
  const storage = volume("/attachments");
  for (const n of [2, 3]) {
    const editSequence = async () =>
      (
        await sql`select sequence::text from search_outbox where message_id=${target.id} order by search_outbox.sequence`
      ).map((r) => BigInt(r.sequence));
    const count = (await editSequence()).length;
    await duringEdit(n, async () => {
      if (n === 2) await archive.completeFiles(db, storage, transfers);
      else await archive.erase(db, storage, guildId, channelId, target.id, false);
    });
    const [edit, following, ...extra] = (await editSequence()).slice(count);
    assert.equal(edit, editing);
    assert(edit && following && following > edit);
    assert.deepEqual(extra, []);
  }
  assert.deepEqual(await read(), { id: target.id, erased: true });
  console.log("OK: consistent snapshot, attachment and erase ordering");
}
try {
  await delivery();
  await snapshots();
  await races();
} finally {
  await sql.end();
}
