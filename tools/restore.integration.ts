import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { login } from "./auth.integration.ts";
import { environment, sessionId } from "./environment.ts";
import { until } from "./until.integration.ts";
import { parseZip64 } from "./zip-fixture.integration.ts";

const copy = mkdtempSync("/tmp/casru-restore-");
const env = environment(sessionId("verify"));
const { compose } = env;
const exec = (service: string, ...args: string[]) => compose("exec", "-T", service, ...args);
const query = (q: string) => exec("db", "psql", "-U", "archive", "-Atc", q);
const drain = () => until(() => query("select count(*) from search_outbox") === "0", "索引の反映");
const verify = (mode: string, id: string) =>
  compose(
    "run",
    "--rm",
    "-T",
    "--no-deps",
    "-e",
    "APP_ENV=verify",
    "api",
    "node",
    "tools/restore-post.integration.ts",
    mode,
    id,
  );
const active = () => query("select name from search_indexes where state='active'");
const search = (...args: string[]) => exec("search", "curl", "-fsS", ...args);
const guild = "/guilds/4";
const channel = `${guild}/channels/401`;
const path = `${channel}/messages`;
const selection = [{ guildId: "4", nodeId: "401" }];
try {
  env.build();
  let url = await env.up();
  async function session() {
    const res = await login(url, readFileSync(env.adminSecret, "utf8").trim());
    const cookie = res.headers.get("set-cookie")?.split(";")[0];
    assert(cookie);
    return async (route: string, body?: unknown, status = 200) => {
      const res = await fetch(`${url}/api${route}`, {
        headers: {
          cookie,
          origin: url,
          "x-casru": "1",
          ...(route === "/exports" ? { "x-casru-export": "1" } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        method: route === guild ? "PUT" : body || route.endsWith("/simulate") ? "POST" : "GET",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(res.status, status, route);
      return res;
    };
  }
  const before = await session();
  await before(guild, { enabled: true });
  for (let i = 0; i < 2; i++)
    assert.equal((await (await before(`${channel}/simulate`)).json()).saved, true);
  await drain();
  const old = active();
  const [removed, kept] = query("select id from messages order by id").split("\n");
  assert(removed && kept && /^\d+$/.test(removed) && /^\d+$/.test(kept));
  const original = query("select message_id,storage_key from attachments order by message_id");
  const backupState = () =>
    query(
      "select (select count(*) from messages),(select count(*) from message_revisions),(select count(*) from attachments),(select count(*) from blocked_messages)",
    );
  assert.equal(backupState(), "2|4|2|0");
  const job = randomUUID();
  compose("stop", "web", "api", "bot");
  compose("cp", "-a", "api:/attachments/.", copy);
  const keys = original.split("\n").map((row) => row.split("|")[1]);
  assert.deepEqual(readdirSync(copy).sort(), keys.toSorted());
  query(`insert into backup_jobs(id,selection,message_limit) values ('${job}','${JSON.stringify(selection)}',10);
    insert into backup_job_targets(job_id,guild_id,channel_id,state,reason,before_id,scanned,added)
    values ('${job}','4','401','interrupted','interrupted','${kept}',2,1)`);
  exec("db", "pg_dump", "-U", "archive", "-Fc", "-f", "/tmp/copy.dump", "archive");
  verify("erase", removed);
  assert.equal(backupState(), "1|2|1|1");
  // Simulate the loss of the other file too. Only the first ID is on the external list.
  verify("erase", kept);
  const files = () => compose("run", "--rm", "-T", "--no-deps", "api", "ls", "-1", "/attachments");
  assert.equal(files(), "");
  exec(
    "db",
    "pg_restore",
    "--exit-on-error",
    "--single-transaction",
    "--clean",
    "-U",
    "archive",
    "-d",
    "archive",
    "/tmp/copy.dump",
  );
  assert.equal(backupState(), "2|4|2|0");
  assert.equal(
    query("select message_id,storage_key from attachments order by message_id"),
    original,
  );
  compose("cp", "-a", `${copy}/.`, "api:/attachments/");
  assert.deepEqual(files().split("\n"), keys.toSorted());
  verify("erase", removed);
  assert.equal(files(), keys[1]);
  assert.equal(backupState(), "1|2|1|1");
  assert.equal(query("select message_id from blocked_messages"), removed);
  verify("replay", removed);
  assert.equal(backupState(), "1|2|1|1");
  assert.match(old, /^posts-[a-z0-9-]+$/);
  search("-X", "DELETE", `http://localhost:9200/${old}`);
  compose("start", "bot");
  compose("run", "--rm", "-T", "--no-deps", "api", "node", "tools/rebuild.ts");
  await drain();
  const fresh = active();
  assert.notEqual(fresh, old);
  // A concurrent erasure delivery may leave an ID-only tombstone in the new index.
  const base = `http://localhost:9200/${fresh}`;
  search("-X", "POST", `${base}/_refresh`);
  const docs = JSON.parse(search(`${base}/_search?size=3`)).hits;
  assert.equal(docs.total.value, docs.hits.length);
  assert.equal(docs.hits.filter((h: { _id: string }) => h._id === kept).length, 1);
  assert.deepEqual(
    docs.hits
      .filter((h: { _id: string }) => h._id !== kept)
      .map((h: { _source: unknown }) => h._source),
    docs.hits.length === 1 ? [] : [{ id: removed, erased: true }],
  );
  url = await env.up();
  const after = await session();
  const rows = await (await after(path)).json();
  assert.deepEqual(
    rows.map((m: { id: string }) => m.id),
    [kept],
  );
  await after(`${path}/${removed}`, undefined, 404);
  await after(`${path}/${removed}/attachments/${removed}`, undefined, 404);
  assert.equal((await (await after(`${path}/${kept}`)).json()).length, 2);
  const file = Buffer.from(
    await (await after(`${path}/${kept}/attachments/${kept}`)).arrayBuffer(),
  );
  assert.deepEqual(file, readFileSync(`${copy}/${keys[1]}`));
  const hits = await (
    await after("/search", {
      scope: { selection },
      condition: { type: "text", value: "打ち合わせ" },
      includeHistory: true,
    })
  ).json();
  assert.deepEqual(
    hits.hits.map((m: { id: string }) => m.id),
    [kept],
  );
  const zip = parseZip64(
    Buffer.from(await (await after("/exports", { mode: "hierarchy", selection })).arrayBuffer()),
  );
  assert.deepEqual([...zip.keys()].sort(), [
    `files/${kept}/${kept}`,
    "manifest.json",
    "messages.json",
  ]);
  assert.deepEqual(zip.get(`files/${kept}/${kept}`), file);
  const posts = JSON.parse(zip.get("messages.json")?.toString() ?? "[]");
  assert.deepEqual(
    posts.map((m: { id: string }) => m.id),
    [kept],
  );
  assert.equal(posts[0].versions.length, 2);
  const probe = randomUUID();
  await after(
    "/backup-jobs",
    { requestId: probe, selection: [{ guildId: "4", nodeId: "402" }], limit: 1 },
    202,
  );
  await until(
    () => query(`select state from backup_job_targets where job_id='${probe}'`) === "completed",
    "復旧後の新規依頼を処理する",
  );
  assert.equal(
    query(`select state,before_id,scanned,added from backup_job_targets where job_id='${job}'`),
    `interrupted|${kept}|2|1`,
  );
  console.log("復旧後に禁止を再適用し、再取得、全版、添付、検索、ZIPと中断位置を確認しました");
} finally {
  rmSync(copy, { recursive: true });
  env.dispose();
}
