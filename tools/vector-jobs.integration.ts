import { strict as assert } from "node:assert";
import * as archive from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, listGuilds, readGuild } from "@casru/scope/postgres";
import { GenerationError, generation, runVectorJob } from "@casru/search/generation";
import { vectorIndexName } from "@casru/search/opensearch";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect(),
  disk = volume("/attachments"),
  base = "http://search:9200";
const place = { guildId: "9520", channelId: "9521" };
const selection = [
  { guildId: place.guildId, nodeId: null },
  { guildId: place.guildId, nodeId: place.channelId },
];
let capacity = true;
const jobs = archive.vectorJobs(
  db,
  () => listGuilds(db),
  () => capacity,
);
const store = archive.vectorStore(db);
const model = { model: "test", version: "1", dimensions: 3 };
let version = "1",
  captions = 0,
  images = 0,
  fail = true,
  expire = false;
const conversations: string[] = [];
const save = (i: number) =>
  db.transaction((tx) =>
    archive.persist(
      tx,
      {
        ...place,
        id: String(9530 + i),
        kind: "create",
        author: "合成",
        createdAt: new Date(
          1700000000000 + i * 1000 + (i >= 26 ? 345600000 : i >= 24 ? 172800000 : 0),
        ).toISOString(),
        content: i >= 26 ? "" : "投稿" + i,
        reference: i === 24 ? { kind: "reply", id: "9553" } : null,
        attachments: [1, 23, 25, 26, 27].includes(i)
          ? (i === 1 ? [1, 2, 3, 4] : [i]).map((n) => ({
              id: String(n),
              name: n + ".png",
              size: 1,
              open: async () =>
                (async function* () {
                  yield Buffer.from([n]);
                })(),
            }))
          : [],
      },
      "manual",
      (g) => readGuild(tx, g),
    ),
  );
const provider = () => ({
  ...generation({
    common: { url: "http://localhost/v1" },
    conversation: { ...model, version },
    image: model,
    caption: model,
  }),
  async caption() {
    captions++;
    if (fail && captions === 2) throw new GenerationError("invalid");
    return "写真" + captions;
  },
  async image() {
    images++;
    return [0, 1, 0];
  },
  async conversations([text]: string[]) {
    assert(text);
    conversations.push(text);
    if (expire) {
      expire = false;
      await save(21);
      await sql`update vector_jobs set expires=now()-interval '1 minute' where state='running'`;
    }
    if (fail && text.startsWith("発言: 投稿6\n")) throw new GenerationError("invalid");
    return [[1, 0, 0]];
  },
});
const run = () => runVectorJob(jobs, store, disk, base, provider);
const request = async (limit: number | null = null) => {
  const input = { requestId: crypto.randomUUID(), selection, limit };
  const result = await jobs.request(input);
  assert(typeof result === "object");
  assert.deepEqual(await jobs.request(input), result);
  assert.equal(await jobs.request({ ...input, limit: 99 }), "conflict");
  return result.id;
};
const progress = async (id: string) => (await jobs.list()).find((x) => x.id === id);
try {
  await discover(db, {
    id: place.guildId,
    name: "合成",
    nodes: [
      { id: place.channelId, name: "合成", kind: "channel", parentId: null, accessible: true },
    ],
  });
  await enable(db, place.guildId, true);
  for (let i = 1; i <= 20; i++) await archive.completeFiles(db, disk, (await save(i)).transfers);
  const separate = { ...model, version: "isolated" };
  const isolated = {
    common: { url: "http://localhost/v1" },
    conversation: separate,
    image: separate,
    caption: separate,
  };
  const attempts = { caption: 0, image: 0, conversation: 0 };
  const partialRun = async (
    config: Parameters<typeof generation>[0],
    failure?: "timeout" | "unavailable",
  ) => {
    const id = await request();
    await runVectorJob(jobs, store, disk, base, () => ({
      ...generation(config),
      async caption() {
        attempts.caption++;
        if (failure) throw new GenerationError(failure);
        return "説明";
      },
      async image() {
        attempts.image++;
        return [0, 1, 0];
      },
      async conversations() {
        attempts.conversation++;
        return [[1, 0, 0]];
      },
    }));
    return progress(id);
  };
  const { caption: _caption, ...noCaption } = isolated;
  const incomplete = await partialRun(noCaption);
  assert.equal(incomplete?.state, "partial");
  assert(incomplete.targets[0]?.reasons.includes("caption.unconfigured"));
  assert.deepEqual(attempts, { image: 4, conversation: 3, caption: 0 });
  for (const failure of ["timeout", "unavailable"] as const) {
    const before = { ...attempts };
    const job = await partialRun(
      {
        ...isolated,
        conversation: { ...model, version: failure },
        image: { ...model, version: failure },
      },
      failure,
    );
    assert.equal(job?.state, "partial");
    assert(job.targets[0]?.reasons.includes("caption." + failure));
    assert.deepEqual(attempts, {
      caption: before.caption + 1,
      image: before.image + 4,
      conversation: before.conversation + 3,
    });
  }
  const { conversation: _conversation, ...noTalk } = isolated;
  const onlyPhotos = await partialRun(noTalk);
  assert(onlyPhotos?.targets[0]?.reasons.includes("conversation.unconfigured"));
  assert.equal(attempts.caption, 6);
  const { image: _image, ...noImage } = isolated;
  const priorCalls = attempts.conversation;
  const noPictures = await partialRun(noImage);
  assert.equal(attempts.conversation - priorCalls, 1, "説明を加えた会話だけを更新する");
  assert(noPictures?.targets[0]?.reasons.includes("image.unconfigured"));
  const beforeRepair = { ...attempts };
  assert.equal((await partialRun(isolated))?.state, "completed");
  assert.deepEqual(attempts, beforeRepair);
  const allOff = await partialRun({});
  assert.equal(allOff?.reason, "unconfigured");
  const unavailable = await request();
  let failedImages = 0,
    failedTalks = 0;
  await runVectorJob(jobs, store, disk, base, () => ({
    ...generation({
      ...isolated,
      image: { ...model, version: "broken" },
      conversation: { ...model, version: "broken" },
    }),
    async image() {
      failedImages++;
      throw new GenerationError("unavailable");
    },
    async conversations() {
      failedTalks++;
      throw new GenerationError("timeout");
    },
  }));
  const reasons = (await progress(unavailable))?.targets[0]?.reasons;
  assert(reasons?.includes("image.unavailable") && reasons.includes("conversation.timeout"));
  assert.deepEqual([failedImages, failedTalks], [1, 1]);
  const first = await request();
  await run();
  assert.equal((await progress(first))?.state, "partial");
  assert((await progress(first))?.targets[0]?.reasons.includes("caption.invalid"));
  assert.equal((await progress(first))?.targets.length, 1);
  assert.deepEqual([images, captions, conversations.length], [4, 4, 3]);
  assert.equal(conversations.find((t) => t.includes("投稿1\n"))?.match(/写真/g)?.length, 3);
  fail = false;
  const next = await request();
  await run();
  assert.equal((await progress(next))?.state, "completed");
  assert.deepEqual([images, captions, conversations.length], [4, 5, 5]);
  assert(conversations.slice(3).some((t) => t.startsWith("発言: 投稿6\n")));
  assert(conversations.slice(3).some((t) => t.includes("写真5")));
  const image = { kind: "image" as const, profile: provider().profile("image"), dimensions: 3 };
  assert((await fetch(base + "/" + vectorIndexName(image), { method: "DELETE" })).ok);
  await request();
  await run();
  assert.deepEqual([images, captions, conversations.length], [8, 5, 5]);
  version = "2";
  expire = true;
  const interrupted = await request(1);
  await run();
  assert.equal((await progress(interrupted))?.state, "interrupted");
  const talk = {
    kind: "conversation" as const,
    profile: provider().profile("conversation"),
    dimensions: 3,
  };
  assert.equal((await store.ready(place, talk)).length, 0);
  assert.equal(await run(), false);
  capacity = false;
  assert.equal(await jobs.resume(interrupted), "limited");
  capacity = true;
  assert.deepEqual(await jobs.resume(interrupted), { id: interrupted });
  await run();
  assert.equal((await progress(interrupted))?.state, "completed");
  assert.equal((await store.ready(place, talk)).length, 1);
  const early = await request();
  capacity = false;
  await run();
  assert.equal((await progress(early))?.reason, "capacity");
  capacity = true;
  await save(22);
  await request();
  await run();
  const latest = (await store.ready(place, talk)).find((u) =>
    u.refs.some((r) => r.messageId === "9552"),
  );
  assert(latest);
  assert.deepEqual(await jobs.resume(early), { id: early });
  await run();
  assert.equal(
    (await store.ready(place, talk, [latest.id])).length,
    1,
    "古い依頼の再開で上限後の生成物を取り下げない",
  );
  await archive.erase(db, disk, place.guildId, place.channelId, "9531", true);
  assert.equal(
    (await sql`select count(*)::int as n from vector_captions where message_id='9531'`)[0]?.n,
    0,
  );
  await request();
  await run();
  assert.equal((await store.ready(place, image)).length, 0);
  assert.equal(images, 8);
  await archive.completeFiles(db, disk, (await save(23)).transfers);
  await save(24);
  await save(25);
  const partial = await request();
  await runVectorJob(jobs, store, disk, base, () => ({
    ...provider(),
    caption: async () => {
      throw new GenerationError("invalid");
    },
  }));
  assert((await progress(partial))?.targets[0]?.reasons.includes("pending"));
  const prior = (await store.ready(place, talk)).find((u) =>
    u.refs.some((r) => r.role === "reply" && r.messageId === "9553"),
  );
  assert(prior);
  const replacement = await request(2);
  await runVectorJob(jobs, store, disk, base, () => ({
    ...provider(),
    conversations: async () => {
      throw new GenerationError("limit");
    },
  }));
  assert.equal((await progress(replacement))?.state, "partial");
  assert.equal(
    (await store.ready(place, talk, [prior.id])).length,
    1,
    "説明を補った会話の生成失敗時も成功済みの会話を残す",
  );
  await request();
  await run();
  assert.equal((await store.ready(place, talk, [prior.id])).length, 0);
  assert(conversations.some((t) => t.includes("投稿24") && t.includes("写真6")));
  assert((await fetch(base + "/" + vectorIndexName(talk), { method: "DELETE" })).ok);
  const before = conversations.length;
  await request();
  await run();
  assert(conversations.length > before);
  assert.equal(captions, 6);
  const stopped = await request();
  await runVectorJob(jobs, store, disk, base, provider, () => true);
  assert.equal((await progress(stopped))?.reason, "stopped");
  version = "4";
  const edited = await request();
  await runVectorJob(jobs, store, disk, base, () => ({
    ...provider(),
    conversations: async () => {
      await sql`update message_revisions set content='編集' where message_id='9532'`;
      return [[1, 0, 0]];
    },
  }));
  assert.equal((await progress(edited))?.reason, "changed");
  // Temporarily removing the caption endpoint must not retire a valid image-only conversation.
  for (const n of [26, 27]) await archive.completeFiles(db, disk, (await save(n)).transfers);
  await partialRun(isolated);
  const photoTalk = { ...talk, profile: generation(isolated).profile("conversation") };
  const pair = (await store.ready(place, photoTalk)).find((u) =>
    u.refs.some((r) => r.messageId === "9556"),
  );
  assert(pair);
  let reads = 0;
  const report = await request(1);
  await runVectorJob(
    jobs,
    store,
    {
      ...disk,
      read: async (key) => {
        reads++;
        return disk.read(key);
      },
    },
    base,
    () => generation(noCaption),
  );
  assert((await progress(report))?.targets[0]?.reasons.includes("caption.unconfigured"));
  assert.equal(reads, 0, "設定だけが不足する場合は画像本体を読み直さない");
  await partialRun(noCaption);
  assert.equal((await store.ready(place, photoTalk, [pair.id])).length, 1);
  const limited = await request(1);
  await runVectorJob(jobs, store, disk, base, () => ({
    ...generation({ ...noCaption, conversation: { ...model, version: "limited" } }),
    conversations: async () => [[1, 0, 0]],
  }));
  assert.equal(
    (await progress(limited))?.targets[0]?.generated,
    1,
    "説明待ちの新しい画像より生成できる会話を優先する",
  );
  const changedCaption = { ...isolated, caption: { ...model, version: "changed" } };
  const beforeFailure = attempts.conversation;
  const failed = await partialRun(changedCaption, "timeout");
  assert(failed?.targets[0]?.reasons.includes("caption.timeout"));
  assert.equal(
    (await store.ready(place, photoTalk, [pair.id])).length,
    1,
    "説明モデル切替時の障害でも画像だけの会話を残す",
  );
  assert.equal(attempts.conversation, beforeFailure, "説明なしで既存の会話を置き換えない");
  await partialRun(changedCaption);
  assert.equal((await store.ready(place, photoTalk, [pair.id])).length, 0);
  console.log("OK: manual vector jobs, partial repair, index loss, leases and erasure");
} finally {
  await sql.end({ timeout: 2 });
}
