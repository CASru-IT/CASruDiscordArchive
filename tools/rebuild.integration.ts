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
    const response = await fetch(
      base +
        "/" +
        name +
        "/_doc/" +
        key +
        "?_source_excludes=contentPattern,contentPatternUnsafe,versions.contentExact,versions.contentLong,versions.contentFingerprint",
    );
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
  assert((await fetch(base + "/" + replaced, { method: "PUT" })).ok);
  const compatible = await beginRebuild(db, base);
  assert.notEqual(compatible, replaced);
  assert.equal(await catalog.active(), name);
  await drop(name);
  assert.equal(await rebuildSearch(db, base), true);
  assert.equal(await catalog.active(), compatible);
  await drain();
  console.log("OK: new target after loss and mapping change, rebuilt without active index");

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
  await drop(compatible);
  assert(
    (
      await fetch(`${base}/${compatible}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(legacyDefinition),
      })
    ).ok,
  );
  const migrated = await beginRebuild(db, base);
  assert.notEqual(migrated, compatible);
  assert.equal(await catalog.active(), compatible);
  assert.equal(await rebuildSearch(db, base), true);
  assert.equal(await catalog.active(), migrated);
  await drain();
  const erasedDoc = await fetch(`${base}/${migrated}/_doc/${id}`);
  assert.equal(erasedDoc.status, 404);
  type IndexedVersion = {
    current: boolean;
    id: string;
    author: string;
    createdAt: string;
    edited: boolean;
    deleted: boolean;
    files: { name: string; extensions: string[] }[];
  };
  const indexedFiles: { name: string; extensions: string[] }[] = [];
  for (const row of rows) {
    const liveDoc = await (
      await fetch(
        `${base}/${migrated}/_doc/${row.id}?_source_excludes=contentPattern,contentPatternUnsafe,versions.contentExact,versions.contentLong,versions.contentFingerprint`,
      )
    ).json();
    assert.deepEqual(liveDoc._source, project(await readForIndex(db, row.id)));
    const versions = liveDoc._source.versions as IndexedVersion[];
    assert.equal(versions.filter((v) => v.current).length, 1);
    for (const v of versions) {
      assert.equal(v.id, row.id);
      assert.equal(typeof v.author, "string");
      assert.equal(typeof v.createdAt, "string");
      assert.equal(typeof v.edited, "boolean");
      assert.equal(typeof v.deleted, "boolean");
      for (const file of v.files) {
        assert.ok(Array.isArray(file.extensions));
        indexedFiles.push(file);
      }
    }
  }
  assert.ok(indexedFiles.length > 0, "移行後の添付付き版が存在すること");
  const memo = indexedFiles.find((file) => file.name === "メモ.txt");
  assert.ok(memo, "模擬投稿の添付ファイルが索引に含まれていること");
  assert.deepEqual(memo.extensions, ["txt"]);
  console.log("OK: migrated active legacy mapping index with per-version fields and extensions");
} finally {
  await sql.end({ timeout: 2 });
}
