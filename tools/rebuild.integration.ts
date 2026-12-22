import { strict as assert } from "node:assert";
import { setTimeout as wait } from "node:timers/promises";
import { erase, indexCatalog, readForIndex } from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { project } from "@casru/search";
import { openSimulator } from "@casru/simulator";
import { beginRebuild, rebuildSearch } from "./rebuild.ts";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用");
const { db, sql } = connect();
const base = "http://search:9200";
const catalog = indexCatalog(db);
async function drain() {
  for (let i = 0; i < 120; i++) {
    if (!(await sql`select 1 from search_outbox limit 1`).length) return;
    await wait(250);
  }
  throw Error("依頼が残っています");
}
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
  assert((await fetch(base + "/" + replaced, { method: "PUT" })).ok);
  const compatible = await beginRebuild(db, base);
  assert.notEqual(compatible, replaced);
  assert.equal(await catalog.active(), name);
  await drop(name);
  assert.equal(await rebuildSearch(db, base), true);
  assert.equal(await catalog.active(), compatible);
  await drain();
  console.log("OK: new target after loss and mapping change, rebuilt without active index");
} finally {
  await sql.end({ timeout: 2 });
}
