import { strict as assert } from "node:assert";
import type { IncomingObservation } from "@casru/archive";
import { completeFiles, erase, persist, vectorJobs, vectorStore } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, listGuilds, readGuild } from "@casru/scope/postgres";
import { GenerationError, generation, runVectorJob } from "@casru/search/generation";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect(),
  disk = volume("/attachments"),
  store = vectorStore(db);
const place = { guildId: "9710", channelId: "9711" };
const selection = [{ guildId: place.guildId, nodeId: null }];
const jobs = vectorJobs(
  db,
  () => listGuilds(db),
  () => true,
);
const model = { model: "updates", version: "1", dimensions: 3 };
const calls: string[] = [];
let down = true,
  photos = 0;
const save = (event: IncomingObservation) =>
  db.transaction((tx) => persist(tx, event, "manual", (g) => readGuild(tx, g)));
const create = (n: number) => ({
  ...place,
  kind: "create" as const,
  id: String(9800 + n),
  author: "合成",
  createdAt: new Date(1700000000000 + n * 1000).toISOString(),
  content: "行" + n,
  reference: null,
});
const provider = () => ({
  ...generation({
    common: { url: "http://localhost/v1" },
    image: model,
    caption: model,
    conversation: model,
  }),
  async conversations([text]: string[]) {
    assert(text);
    calls.push(text);
    if (down) {
      await save(create(15));
      throw new GenerationError("unavailable");
    }
    return [[1, 0, 0]];
  },
  async caption() {
    return "合成写真";
  },
  async image() {
    photos++;
    return [0, 1, 0];
  },
});
const run = () => runVectorJob(jobs, store, disk, "http://search:9200", provider);
const tick = async () => {
  await sql`update vector_updates set next_scan=now() where channel_id='9711'`;
  await run();
};
const age = async (n: number) => {
  await sql`update messages set input_at=now()-interval '61 minutes' where channel_id='9711' and id::int<=${9800 + n}`;
};
const status = async () => (await jobs.updates()).find((p) => p.channelId === place.channelId);
try {
  await discover(db, {
    id: place.guildId,
    name: "合成",
    nodes: [
      { id: place.channelId, name: "合成", kind: "channel", parentId: null, accessible: true },
    ],
  });
  await enable(db, place.guildId, true);
  await save({ ...create(0), createdAt: "2020-01-01T00:00:00Z" });
  await save({ ...create(-1), createdAt: "2020-01-01T00:00:01Z" });
  await sql`update messages set input_at=now()-interval '3 hours' where channel_id='9711'`;
  assert(await jobs.configure({ selection, enabled: true }));
  await sql`update vector_updates set enabled_at=now()-interval '2 hours' where channel_id='9711'`;
  for (let i = 1; i <= 14; i++) await save(create(i));
  await tick();
  assert.equal(calls.length, 0);
  assert.equal((await status())?.waiting, 2);
  await sql`update messages set input_at=now()-interval '61 minutes' where channel_id='9711' and id::int between 9801 and 9810`;
  await tick();
  assert.equal(calls.length, 1);
  assert(calls[0]?.startsWith("発言: 行1\n"));
  assert.equal((await status())?.manual, 1);
  assert.deepEqual((await status())?.reasons, [{ code: "conversation.unavailable", count: 1 }]);
  down = false;
  await age(15);
  await tick();
  assert.equal(calls.length, 2);
  assert(calls[1]?.startsWith("発言: 行6\n"));
  await tick();
  assert.equal(calls.length, 2);
  assert.equal((await status())?.manual, 1);
  await jobs.request({ requestId: crypto.randomUUID(), selection, limit: null });
  await run();
  await tick();
  assert.equal((await status())?.manual, 0);
  const before = calls.length;
  await save({
    ...place,
    id: "9807",
    kind: "edit",
    content: "修正",
    editedAt: "2025-01-01T00:00:00Z",
  });
  await tick();
  assert.equal((await status())?.waiting, 2);
  assert.equal(calls.length, before);
  await age(15);
  await tick();
  assert.equal(calls.length, before + 2);
  const added = await save({
    ...create(16),
    attachments: [
      {
        id: "21",
        name: "photo.png",
        size: 1,
        open: async () =>
          (async function* () {
            yield Buffer.from("x");
          })(),
      },
    ],
  });
  await age(16);
  await completeFiles(db, disk, added.transfers);
  await tick();
  assert.equal(photos, 0);
  await age(16);
  await sql`update vector_updates set next_scan=now() where channel_id='9711'`;
  const beforePhoto = calls.length;
  await runVectorJob(jobs, store, disk, "http://search:9200", () => ({
    ...provider(),
    ...generation({ common: { url: "http://localhost/v1" }, image: model, conversation: model }),
    image: provider().image,
    conversations: provider().conversations,
  }));
  assert.equal(photos, 1);
  assert(calls.length > beforePhoto);
  assert((await status())?.reasons.some((r) => r.code === "caption.unconfigured"));
  await tick();
  assert.equal(photos, 1);
  const busy = await jobs.request({ requestId: crypto.randomUUID(), selection, limit: 1 });
  assert(typeof busy === "object");
  const manual = await jobs.claim();
  assert(manual);
  await sql`update vector_updates set next_scan=now()`;
  assert.equal(await jobs.claim(), undefined);
  await manual.finish("interrupted");
  assert(await jobs.configure({ selection, enabled: false }));
  await erase(db, disk, place.guildId, place.channelId, "9816", true);
  assert.equal((await store.related("9816")).length, 0);
  await save(create(17));
  await age(17);
  assert.equal(await run(), false);
  assert(await jobs.configure({ selection, enabled: true }));
  await tick();
  assert.equal((await status())?.waiting, 0);
  await jobs.configure({ selection, enabled: false });
  const late = (i: number) => ({
    ...create(i),
    createdAt: new Date(1800000000000 + i * 1000).toISOString(),
  });
  for (let i = 40; i < 65; i++) await save(late(i));
  await jobs.request({ requestId: crypto.randomUUID(), selection, limit: null });
  await run();
  await sql`update messages set input_at=now()-interval '4 hours' where channel_id='9711'`;
  await jobs.configure({ selection, enabled: true });
  await sql`update vector_updates set enabled_at=now()-interval '2 hours' where channel_id='9711'`;
  const old = calls.length;
  const preserved = (await store.related("9864")).map((r) => r.unitId);
  assert.equal(preserved.length, 1);
  await save(late(39));
  await tick();
  assert.equal((await status())?.waiting, 4, "初回巡回前の挿入でも既構築の範囲を差し替える");
  await save(late(38));
  await tick();
  assert.equal((await status())?.waiting, 4, "再度のずれでも差し替えを失わない");
  assert.equal(calls.length, old);
  await sql`update vector_updates set state=(select jsonb_agg(jsonb_set(u,'{due}','0')) from jsonb_array_elements(state) u) where channel_id='9711'`;
  await tick();
  assert.equal(calls.length, old + 4);
  assert.deepEqual(
    (await store.related("9864")).map((r) => r.unitId),
    preserved,
  );
  await save(late(40));
  await save({ ...place, id: "9840", kind: "delete" });
  await save({
    ...place,
    id: "9841",
    kind: "react",
    action: "add",
    burst: false,
    emoji: { id: null, name: "🌊", animated: false },
    userId: "9001",
    userName: "合成",
  });
  await tick();
  assert.equal((await status())?.waiting, 0);
  assert.equal(calls.length, old + 4);
  await erase(db, disk, place.guildId, place.channelId, "9839", true);
  await tick();
  assert.equal(calls.length, old + 4, "消去後の差し替えも待機");
  assert((await status())?.waiting);
  await jobs.configure({ selection, enabled: false });
  await jobs.configure({ selection, enabled: true });
  await sql`update vector_updates set enabled_at=now()-interval '90 minutes' where channel_id='9711'`;
  await sql`update messages set input_at=now()-interval '3 hours' where channel_id='9711'`;
  const reply = {
    ...create(69),
    createdAt: "2028-01-01T00:00:00Z",
    reference: { kind: "reply" as const, id: "9840" },
  };
  await save(reply);
  await sql`update messages set input_at=now()-interval '61 minutes' where id='9869'`;
  const restart = vectorJobs(
    db,
    () => listGuilds(db),
    () => true,
  );
  await runVectorJob(restart, store, disk, "http://search:9200", provider);
  assert(calls.at(-1)?.includes("行69"));
  await save({
    ...place,
    id: "9840",
    kind: "edit",
    editedAt: "2027-09-01T00:00:00Z",
    content: "返信元の編集",
  });
  await tick();
  assert(((await status())?.waiting ?? 0) >= 2);
  await sql`update vector_updates set state=(select jsonb_agg(jsonb_set(u,'{due}','0')) from jsonb_array_elements(state) u),next_scan=now()`;
  await runVectorJob(jobs, store, disk, "http://search:9200", () => ({
    ...provider(),
    conversations: async ([text]: string[]) => {
      if (text?.includes("行69"))
        await erase(db, disk, place.guildId, place.channelId, "9869", true);
      else throw new GenerationError("timeout");
      return [[1, 0, 0]];
    },
  }));
  assert.equal((await store.related("9869")).length, 0);
  assert((await status())?.reasons.some((r) => r.code === "conversation.timeout"));
  await sql`update vector_updates set next_scan=now()`;
  const taken = await jobs.claim();
  assert(taken);
  await sql`update vector_updates set expires=now()-interval '1 minute'`;
  await assert.rejects(taken.renew());
  await jobs.configure({ selection, enabled: false });
  // The old place API could enable a thread separately from its parent.
  const guildId = "97900";
  const node = (id: string, kind: "channel" | "thread" | "category", parentId: string | null) => ({
    id,
    kind,
    parentId,
    name: id,
    rule: "inherit" as const,
    accessible: true,
  });
  const nodes = [
    node("97901", "category", null),
    node("97902", "channel", "97901"),
    node("97903", "thread", "97902"),
  ];
  const settings = vectorJobs(
    db,
    async () => [{ id: guildId, name: "合成", enabledSince: null, nodes }],
    () => true,
  );
  const legacy = { selection: [{ guildId, nodeId: "97903" }], enabled: true };
  const targets = async () =>
    (await settings.updates()).filter((p) => p.guildId === guildId).map((p) => p.channelId);
  assert(await settings.configure(legacy));
  assert(await settings.changePolicy({ guildId, enabled: true }));
  assert.deepEqual(await targets(), ["97903"]);
  assert.equal(await settings.configure(legacy), false);
  for (const nodeId of ["97903", "97999"])
    assert.equal(await settings.changePolicy({ guildId, nodeId, rule: "include" }), false);
  assert(await settings.changePolicy({ guildId, nodeId: "97901", rule: "exclude" }));
  assert.deepEqual(await targets(), []);
  assert(await settings.changePolicy({ guildId, nodeId: "97902", rule: "include" }));
  nodes.push(node("97904", "thread", "97902"), node("97905", "channel", "97901"));
  await settings.reconcilePolicies();
  assert.deepEqual(await targets(), ["97902", "97903", "97904"]);
  assert(await settings.changePolicy({ guildId, enabled: false }));
} finally {
  await sql.end({ timeout: 2 });
}
