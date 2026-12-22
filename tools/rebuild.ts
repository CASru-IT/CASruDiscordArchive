import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { indexCatalog, readForIndex } from "@casru/archive/postgres";
import { connect, type Database } from "@casru/db";
import { rebuild } from "@casru/search";
import { ensureIndex, InvalidIndex, inspection } from "@casru/search/opensearch";

export async function beginRebuild(db: Database, base: string) {
  const catalog = indexCatalog(db);
  for (let attempt = 0; attempt < 2; attempt++) {
    const target = await catalog.reserve("posts-" + randomUUID());
    try {
      await ensureIndex(base, target.name, !target.initialized);
    } catch (error) {
      if (!(error instanceof InvalidIndex)) throw error;
      await catalog.abandon(target.name);
      continue;
    }
    if (!target.initialized) await catalog.prepared(target.name);
    return target.name;
  }
  throw Error("新しい索引を準備できません");
}

export async function rebuildSearch(db: Database, base: string) {
  const name = await beginRebuild(db, base);
  const catalog = indexCatalog(db);
  let retries = 0;
  return rebuild(
    {
      enqueue: async () => {
        const more = await catalog.enqueue(name);
        // Throttle the scan to the worker. Failed deliveries to a broken old index may remain.
        const pending = await catalog.pendingBatch();
        const deadline = Date.now() + 180000;
        while (await pending()) {
          if (Date.now() > deadline) throw Error("投入待ちのため再構築を中断しました");
          await wait(300);
        }
        return more;
      },
      ids: catalog.ids,
      read: (id) => readForIndex(db, id),
      ...inspection(base, name),
      finish: (ok) => catalog.finish(name, ok),
    },
    async () => {
      if (++retries > 10) return false;
      await wait(1000);
      return true;
    },
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.env.OPENSEARCH_URL;
  if (!base) throw Error("検索接続先がありません");
  const { db, sql } = connect();
  try {
    if (!(await rebuildSearch(db, base))) throw Error("照合不一致");
    console.log("照合した索引に切り替えました");
  } catch {
    console.error("再構築を完了できませんでした。参照先と検索接続を確認してください");
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
