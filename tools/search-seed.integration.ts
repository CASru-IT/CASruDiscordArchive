import { strict as assert } from "node:assert";
import { indexCatalog } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { project } from "@casru/search";
import { ensureIndex, indexDocument } from "@casru/search/opensearch";

// Run only in the disposable API container started by search-load.integration.ts.
if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用です");
const count = Number(process.argv[2]);
const batch = 1000;
assert(Number.isSafeInteger(count) && count >= batch && count <= 10000000 && count % batch === 0);
const { db, sql } = connect();
const base = "http://search:9200";

function sample(n: number) {
  const createdAt = new Date(Date.UTC(2025, 0, 1) + n * 1000);
  const content = n % 2 === 0 ? "学祭の準備" : "定例会の連絡";
  const current = n % 5 === 0 ? 2 : 1;
  const versions = [];
  if (current === 2) {
    versions.push({ revision: 1, at: createdAt, content: `花見の予定 ${n}`, files: [] });
  }
  versions.push({
    revision: current,
    at: new Date(createdAt.getTime() + (current - 1) * 500),
    content: `${content} 番号${n}`,
    files: [],
  });
  return {
    id: String(n),
    guildId: "1",
    channelId: "101",
    author: `担当${n % 4}`,
    createdAt,
    deletedAt: null,
    current,
    versions,
  };
}

try {
  assert.equal((await sql`select id from messages limit 1`).length, 0, "空のDBが必要です");
  const name = await indexCatalog(db).active();
  await ensureIndex(base, name);
  for (let offset = 0; offset < count; offset += batch) {
    const posts = Array.from({ length: batch }, (_, i) => sample(offset + i + 1));
    const messages = posts.map((p) => ({
      id: p.id,
      guild_id: p.guildId,
      channel_id: p.channelId,
      author: p.author,
      created_at: p.createdAt.toISOString(),
      current_revision: p.current,
    }));
    const revisions = posts.flatMap((p) =>
      p.versions.map((v) => ({
        message_id: p.id,
        revision: v.revision,
        content: v.content,
        version_at: v.at.toISOString(),
      })),
    );
    await sql`insert into messages ${sql(messages)}`;
    await sql`insert into message_revisions ${sql(revisions)}`;
    const response = await fetch(`${base}/${name}/_bulk`, {
      method: "POST",
      headers: { "content-type": "application/x-ndjson" },
      body: posts
        .map(
          (p) =>
            JSON.stringify({ create: { _id: p.id } }) +
            "\n" +
            JSON.stringify(indexDocument(project(p))) +
            "\n",
        )
        .join(""),
      signal: AbortSignal.timeout(120000),
    });
    assert(response.ok, `一括投入に失敗 HTTP ${response.status}`);
    assert.equal(((await response.json()) as { errors: boolean }).errors, false);
  }
  await sql`analyze messages`;
  await sql`analyze message_revisions`;
  const refresh = await fetch(`${base}/${name}/_refresh`, { method: "POST" });
  assert(refresh.ok);
  await refresh.body?.cancel();
  const result = await fetch(`${base}/${name}/_count`);
  assert(result.ok);
  assert.equal(((await result.json()) as { count: number }).count, count);
  console.log(name);
} finally {
  await sql.end();
}
