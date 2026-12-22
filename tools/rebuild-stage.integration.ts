import { strict as assert } from "node:assert";
import { indexCatalog, readForIndex } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { project } from "@casru/search";
import { indexDocument, indexGeneration } from "@casru/search/opensearch";
import { beginRebuild } from "./rebuild.ts";

if (process.env.APP_ENV !== "verify") throw Error("検証環境専用です");
const base = process.env.OPENSEARCH_URL || "http://search:9200";
const [action, ...args] = process.argv.slice(2);
const { db, sql } = connect();
const catalog = indexCatalog(db);

async function compare(indexName: string, erasedIds: string[]) {
  if (!/^[a-z0-9-]+$/.test(indexName)) throw Error("索引名が不正です");
  const generation = await indexGeneration(base, indexName);
  assert.notEqual(generation, "missing");
  const rows = await sql<{ id: string }[]>`select id from messages order by id`;
  assert(rows.length > 0, "比較対象の投稿がありません");
  for (const id of [...rows.map((row) => row.id), ...erasedIds]) {
    const response = await fetch(`${base}/${indexName}/_doc/${id}`);
    assert.equal(response.ok, true, `${indexName}/_doc/${id}: ${response.status}`);
    const body = (await response.json()) as { _source: unknown };
    const expected = project(await readForIndex(db, id));
    if (erasedIds.includes(id)) assert.deepEqual(expected, { id, erased: true });
    if (generation === "missing") throw Error("索引がありません");
    assert.deepEqual(body._source, indexDocument(expected, generation));
  }
  const refreshed = await fetch(`${base}/${indexName}/_refresh`, { method: "POST" });
  assert.equal(refreshed.ok, true);
  const counted = await fetch(`${base}/${indexName}/_count`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: { bool: { must_not: [{ term: { erased: true } }] } } }),
  });
  assert.equal(counted.ok, true);
  const { count } = (await counted.json()) as { count: number };
  assert.equal(count, rows.length);
  console.log(JSON.stringify({ live: rows.length, erased: erasedIds.length }));
}

try {
  if (action === "partial") {
    const name = await beginRebuild(db, base);
    assert.equal(await catalog.enqueue(name, 1), true);
    const { building } = await catalog.current();
    assert(building?.name === name && building.cursor && !building.scanned);
    console.log(JSON.stringify({ name, cursor: building.cursor }));
  } else if (action === "scanned") {
    const name = await beginRebuild(db, base);
    while (await catalog.enqueue(name, 1)) {
      /* 全件投入 */
    }
    const { building } = await catalog.current();
    assert(building?.name === name && building.scanned);
    console.log(JSON.stringify({ name }));
  } else if (action === "compare") {
    const [indexName, ...erasedIds] = args;
    if (!indexName) throw Error("索引名を指定してください");
    await compare(indexName, erasedIds);
  } else {
    throw Error("partial / scanned / compare");
  }
} finally {
  await sql.end({ timeout: 2 });
}
