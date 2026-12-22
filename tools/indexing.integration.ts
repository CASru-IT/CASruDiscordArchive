import { strict as assert } from "node:assert";
import type { IncomingObservation } from "@casru/archive";
import * as archive from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { discover, enable, readGuild } from "@casru/scope/postgres";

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
      await sql`select attempts, next_attempt::text as lease, last_failure as stage, next_attempt > now() as delayed from search_outbox where sequence=${sequence.toString()}`
    )[0];
  await sql`insert into search_outbox(sequence,message_id) values (${sequence.toString()},${id})`;
  const claims = await Promise.all([archive.claimIndex(db), archive.claimIndex(db)]);
  const old = claims.find(Boolean);
  assert(old);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(old.sequence, sequence);
  assert.equal(old.id, id);
  assert.deepEqual(await state(), { attempts: 1, lease: old.lease, stage: null, delayed: true });
  await sql`update search_outbox set next_attempt=now()-interval '1 second' where sequence=${sequence.toString()}`;
  const current = await archive.claimIndex(db);
  assert(current);
  assert.notEqual(current.lease, old.lease);
  await archive.retryIndex(db, old, "read");
  assert.deepEqual(await state(), {
    attempts: 2,
    lease: current.lease,
    stage: null,
    delayed: true,
  });
  await archive.retryIndex(db, current, "write");
  const failed = await state();
  assert.equal(failed?.stage, "write");
  assert(failed?.delayed);
  assert.notEqual(failed.lease, current.lease);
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
try {
  await delivery();
  await snapshots();
} finally {
  await sql.end();
}
