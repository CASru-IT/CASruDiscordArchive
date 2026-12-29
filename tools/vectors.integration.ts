import { strict as assert } from "node:assert";
import type { IncomingObservation } from "@casru/archive";
import {
  completeFiles,
  erase,
  persist,
  type VectorSource,
  vectorMarks,
  vectorStore,
} from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, listGuilds, readGuild } from "@casru/scope/postgres";
import { vectorResults } from "@casru/search";
import * as index from "@casru/search/opensearch";
import { vectorIndexName, writeVector } from "@casru/search/opensearch";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect();
const store = vectorStore(db);
const disk = volume("/attachments");
const base = "http://search:9200";
const place = { guildId: "9410", channelId: "9411" };
const save = (event: IncomingObservation) =>
  db.transaction((tx) => persist(tx, event, "manual", (g) => readGuild(tx, g)));
const photo = {
  ...place,
  id: "9412",
  kind: "create" as const,
  author: "合成",
  content: "海",
  createdAt: new Date().toISOString(),
  reference: null,
  attachments: [
    {
      id: "1",
      name: "test.png",
      size: 1,
      open: async () =>
        (async function* () {
          yield Buffer.from("A");
        })(),
    },
  ],
};
const profile = "a".repeat(64),
  dimensions = 3;
const image = { kind: "image" as const, profile, dimensions };
const talk = { ...image, kind: "conversation" as const };
const ref = (source: VectorSource) => ({ source, role: "primary" as const });
const picture = (source: VectorSource) => ({
  ...image,
  caption: "合成画像の説明",
  captionProfile: "c".repeat(64),
  refs: [{ source, role: "image" as const, attachmentId: "1" }],
});
const read = async (
  target: { id: string } & Omit<typeof image, "kind"> & { kind: "conversation" | "image" },
) => {
  const response = await fetch(base + "/" + vectorIndexName(target) + "/_doc/" + target.id);
  assert(response.ok);
  return (await response.json())._source;
};
try {
  await discover(db, {
    id: place.guildId,
    name: "合成",
    nodes: [
      { id: place.channelId, name: "合成", kind: "channel", parentId: null, accessible: true },
    ],
  });
  await enable(db, place.guildId, true);
  const first = await save(photo);
  const [pending] = await store.sources(place);
  assert(pending);
  await completeFiles(db, disk, first.transfers);
  for (const id of ["9413", "9414", "9415"])
    await save({ ...photo, id, attachments: [], content: id });
  const [a, b, c, d] = await store.sources(place);
  assert(a && b && c && d);
  assert.equal(a.current, pending.current);
  assert.notEqual(a.fingerprint, pending.fingerprint);
  assert.equal(await store.stage({ ...talk, refs: [ref(pending), ref(b)] }), undefined);
  const entries = [
    picture(a),
    { ...talk, refs: [ref(a), ref(b)] },
    { ...talk, refs: [ref(a), ref(c)] },
    { ...talk, refs: [ref(d), ref(c), { source: a, role: "reply" as const }] },
  ];
  // The guard runs before commit, while registration still owns its locks.
  const saveDuringWrite = async () => {
    await db.transaction(async (tx) => {
      await tx.execute("set local lock_timeout = '2s'");
      await persist(tx, photo, "manual", (g) => readGuild(tx, g));
    });
  };
  assert(await store.saveCaption(a, "1", profile, "合成画像", saveDuringWrite));
  const marks = () => vectorMarks(db, [a.id, b.id], [talk, image]);
  assert.equal((await marks()).size, 0);
  const old = [];
  for (const spec of entries) {
    const row = await store.stage(spec, saveDuringWrite);
    assert(row);
    old.push(row);
    await writeVector(base, row, [1, 0, 0]);
    assert(await store.publish(row.id, saveDuringWrite));
  }
  const delayed = await store.stage({
    ...talk,
    refs: [ref(b), ref(d), { source: a, role: "reply" }],
  });
  assert(delayed);
  assert.deepEqual((await marks()).get(a.id), { conversation: true, images: ["1"] });
  assert.deepEqual((await marks()).get(b.id), { conversation: true, images: [] });
  assert.equal((await vectorMarks(db, [a.id], [{ ...image, profile: "b".repeat(64) }])).size, 0);
  // The third conversation has primary posts d,c. Use b,c so these overlap by half.
  const unrelated = await store.stage({ ...talk, refs: [ref(b), ref(c)] });
  assert(unrelated);
  await writeVector(base, unrelated, [0, 1, 0]);
  assert(await store.publish(unrelated.id));
  assert.equal((await store.ready(place, talk)).length, 4);
  assert.equal((await store.ready(place, { ...talk, profile: "b".repeat(64) })).length, 0);
  assert.equal((await store.ready(place, { ...talk, dimensions: 4 })).length, 0);
  assert.notEqual(vectorIndexName(image), vectorIndexName(talk));
  assert.notEqual(vectorIndexName(image), vectorIndexName({ ...image, profile: "b".repeat(64) }));
  assert.equal((await store.related(a.id)).length, 5);
  async function results(kind: "conversation" | "image") {
    const result = await vectorResults(
      {
        guilds: () => listGuilds(db),
        model: {
          profile: () => profile,
          dimensions: () => dimensions,
          query: async () => [1, 0, 0],
        },
        candidateIds: store.candidateIds,
        erasureCount: store.erasureCount,
        candidates: store.candidates,
        scores: (space, query, ids, deadline) =>
          index.vectorScores(base, space, query, ids, deadline),
      },
      {
        scope: { selection: [{ guildId: place.guildId, nodeId: place.channelId }] },
        kind,
        text: "海",
      },
    );
    assert(result.ok);
    return result.hits;
  }
  const ranked = await results("conversation");
  assert.equal(ranked.length, 4);
  assert.equal(ranked.at(-1)?.id, unrelated.id);
  const best = ranked[0];
  assert(best);
  const split = await index.vectorScores(
    base,
    talk,
    [1, 0, 0],
    [best.id, ...Array.from({ length: 499 }, () => crypto.randomUUID()), unrelated.id],
    Date.now() + 30000,
  );
  assert.equal(split.size, 2);
  assert.equal(split.get(best.id), best.score);
  assert.equal(split.get(unrelated.id), ranked.at(-1)?.score);
  const related = await store.candidates(
    place,
    talk,
    ranked.map((r) => r.id),
    [a.id],
  );
  assert.equal(related.length, 2);
  assert.deepEqual(
    (await results("conversation")).map((h) => h.id),
    ranked.map((h) => h.id),
  );
  assert.equal((await results("image"))[0]?.attachmentId, "1");
  await save({ ...place, id: a.id, kind: "delete" });
  assert((await results("image"))[0]?.posts[0]?.deletedAt);
  assert.equal((await store.ready(place, image))[0]?.caption, "合成画像の説明");
  assert((await store.sources(place))[0]?.deletedAt);
  const beforeErase = await store.erasureCount();
  await erase(db, disk, place.guildId, place.channelId, a.id, false);
  assert.equal(await store.erasureCount(), beforeErase + 1n);
  assert.equal((await marks()).has(a.id), false);
  assert.deepEqual(
    (await results("conversation")).map((h) => h.id),
    [unrelated.id],
  );
  assert.deepEqual(await results("image"), []);
  assert.equal((await store.ready(place, image)).length, 0);
  assert.deepEqual(
    (await store.ready(place, talk)).map((x) => x.id),
    [unrelated.id],
  );
  assert.equal((await store.related(a.id)).length, 0);
  assert.equal((await sql`select id from vector_units where caption is not null`).length, 0);
  assert.equal(await store.publish(delayed.id), false);
  // A delayed registration can land before the deletion reaches OpenSearch.
  await writeVector(base, delayed, [1, 0, 0]);
  assert.equal((await read(delayed)).erased, false);
  await assert.rejects(
    store.flush(async () => {
      throw Error("索引停止");
    }),
  );
  const again = await save(photo);
  await completeFiles(db, disk, again.transfers);
  const [fresh] = await store.sources(place);
  assert(fresh);
  assert.notEqual(fresh.generation, a.generation);
  assert.equal(await store.stage(picture(a)), undefined);
  const replacement = await store.stage(picture(fresh));
  assert(replacement);
  await writeVector(base, replacement, [0, 0, 1]);
  assert(await store.publish(replacement.id));
  await store.flush((row) => writeVector(base, row, null));
  for (const row of [...old, delayed]) {
    await writeVector(base, row, null);
    await assert.rejects(writeVector(base, row, [1, 0, 0]));
    assert.deepEqual(await read(row), { erased: true });
  }
  assert.deepEqual((await read(replacement)).vector, [0, 0, 1]);
  const absent = await store.stage({ ...talk, profile: "d".repeat(64), refs: [ref(b), ref(c)] });
  assert(absent);
  const retry = await store.stage({ ...talk, refs: [ref(c), ref(d)] });
  assert(retry);
  await store.retire([absent.id, retry.id]);
  await assert.rejects(
    store.flush(async (row) => {
      if (row.id === retry.id) throw Error("1件だけ失敗");
      await writeVector(base, row, null);
    }, 30),
  );
  assert.deepEqual(await read(absent), { erased: true });
  assert.equal(
    await store.flush((row) => writeVector(base, row, null)),
    0,
    "失敗した行だけ次の処理から外す",
  );
  await sql`update vector_removals set next_attempt=now() where id=${retry.id}`;
  assert.equal(await store.flush((row) => writeVector(base, row, null)), 1);
  assert.deepEqual(await read(retry), { erased: true });
  const wrong = { ...retry, profile: "e".repeat(64) };
  const created = await fetch(base + "/" + vectorIndexName(wrong), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      settings: { "index.knn": true },
      mappings: {
        properties: {
          vector: {
            type: "knn_vector",
            dimension: 3,
            method: { name: "hnsw", engine: "faiss", space_type: "cosinesimil" },
          },
          erased: { type: "keyword" },
        },
      },
    }),
  });
  assert(created.ok);
  await assert.rejects(writeVector(base, wrong, null), /定義/);
  await sql`update message_revisions set content='補完' where message_id=${fresh.id} and revision=${fresh.current}`;
  assert.equal((await store.ready(place, image)).length, 0);
  await erase(db, disk, place.guildId, place.channelId, fresh.id, true);
  assert.equal((await save(photo)).status, "blocked");
  await store.flush((row) => writeVector(base, row, null));
  assert.deepEqual(await read(replacement), { erased: true });
  assert.equal((await store.ready(place, talk)).length, 1);
  for (const row of [b, c, d]) await erase(db, disk, place.guildId, place.channelId, row.id, false);
  await store.flush((row) => writeVector(base, row, null));
  console.log(
    "OK: vector references, stale writes, reimport, cleanup, Discord deletion and exclusion",
  );
} finally {
  await sql.end({ timeout: 2 });
}
