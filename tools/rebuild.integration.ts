import { strict as assert } from "node:assert";
import { erase, indexCatalog, readForIndex } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { project } from "@casru/search";
import { openSimulator } from "@casru/simulator";
import { beginRebuild, rebuildSearch } from "./rebuild.ts";
import { until } from "./until.integration.ts";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect();
const base = "http://search:9200";
const catalog = indexCatalog(db);
const drain = () =>
  until(
    async () => !(await sql`select 1 from search_outbox limit 1`).length,
    "検索への反映待ちがなくなる",
  );
try {
  const old = await catalog.active();
  const name = await beginRebuild(db, base);
  assert(await catalog.enqueue(name, 1));
  await drain();
  assert.equal(await catalog.active(), old);
  const [first] = await sql`select id from messages order by id limit 1`;
  assert(first);
  const id = first.id;
  const [original] = await sql`select channel_id from messages where id=${id}`;
  assert(original);
  await erase(db, volume("/attachments"), "4", original.channel_id, id, true);
  const simulate = await openSimulator(sql);
  assert(await simulate("4", "413"));
  assert.equal(await rebuildSearch(db, base), true);
  assert.equal(await catalog.active(), name);
  await drain();
  const rows = await sql`select id from messages`;
  assert(rows.length >= 2);
  for (const key of [id, ...rows.map((row) => row.id)]) {
    const response = await fetch(base + "/" + name + "/_doc/" + key);
    assert(response.ok);
    assert.deepEqual((await response.json())._source, project(await readForIndex(db, key)));
  }
  const bad = await beginRebuild(db, base);
  while (await catalog.enqueue(bad, 1)) {
    /* 全件投入 */
  }
  await drain();
  const extra = await fetch(base + "/" + bad + "/_doc/999", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "999", erased: false }),
  });
  assert(extra.ok);
  assert.equal(await rebuildSearch(db, base), false);
  assert.equal(await catalog.active(), name);
  console.log("OK: rebuild resumed with live changes, rejected extra document");
  const lost = await beginRebuild(db, base);
  assert(await catalog.enqueue(lost, 1));
  await drain();
  const checkpoint = (await catalog.current()).building;
  await assert.rejects(beginRebuild(db, "http://127.0.0.1:1"));
  assert.deepEqual((await catalog.current()).building, checkpoint);

  async function drop(index: string) {
    const removed = await fetch(base + "/" + index, { method: "DELETE" });
    assert(removed.ok);
  }
  await drop(lost);
  const replaced = await beginRebuild(db, base);
  assert.notEqual(replaced, lost);
  assert.equal(await catalog.active(), name);
  assert.equal((await catalog.current()).building?.cursor, null);
  await drop(replaced);
  const legacyDefinition = {
    settings: { number_of_shards: 1, number_of_replicas: 0 },
    mappings: {
      dynamic: "strict",
      properties: {
        id: { type: "keyword" },
        erased: { type: "boolean" },
        guildId: { type: "keyword" },
        channelId: { type: "keyword" },
        author: { type: "keyword" },
        createdAt: { type: "date" },
        deletedAt: { type: "date" },
        current: { type: "integer" },
        versions: {
          type: "nested",
          dynamic: "strict",
          properties: {
            revision: { type: "integer" },
            at: { type: "date" },
            content: {
              type: "text",
              analyzer: "kuromoji",
              fields: { raw: { type: "keyword", ignore_above: 8191 } },
            },
            files: {
              type: "nested",
              dynamic: "strict",
              properties: {
                id: { type: "keyword" },
                name: {
                  type: "text",
                  analyzer: "kuromoji",
                  fields: { raw: { type: "keyword", ignore_above: 8191 } },
                },
                size: { type: "long" },
              },
            },
          },
        },
      },
    },
  };
  assert(
    (
      await fetch(base + "/" + replaced, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(legacyDefinition),
      })
    ).ok,
  );
  const compatible = await beginRebuild(db, base);
  assert.notEqual(compatible, replaced);
  assert.equal(await catalog.active(), name);
  await drop(name);
  assert(
    (
      await fetch(base + "/" + name, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(legacyDefinition),
      })
    ).ok,
  );
  assert.equal(await rebuildSearch(db, base), true);
  assert.equal(await catalog.active(), compatible);
  await drain();
  const erasedDoc = await fetch(base + "/" + compatible + "/_doc/" + id);
  assert.equal(erasedDoc.status, 404);
  const liveId = rows[0]?.id;
  assert(liveId);
  const liveDoc = await (await fetch(base + "/" + compatible + "/_doc/" + liveId)).json();
  assert.deepEqual(liveDoc._source, project(await readForIndex(db, liveId)));
  assert.equal(liveDoc._source.versions.filter((v: { current: boolean }) => v.current).length, 1);
  assert.ok(
    liveDoc._source.versions.every(
      (v: {
        id: string;
        author: string;
        createdAt: string;
        edited: boolean;
        deleted: boolean;
        files: { extensions: string[] }[];
      }) =>
        v.id === liveId &&
        typeof v.author === "string" &&
        typeof v.createdAt === "string" &&
        typeof v.edited === "boolean" &&
        typeof v.deleted === "boolean" &&
        v.files.every((f) => Array.isArray(f.extensions)),
    ),
  );
  console.log("OK: new target after loss and legacy mapping migration");
} finally {
  await sql.end({ timeout: 2 });
}
