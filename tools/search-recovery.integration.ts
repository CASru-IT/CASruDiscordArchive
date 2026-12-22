import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { login } from "./auth.integration.ts";
import type { environment } from "./environment.ts";

async function until(condition: () => boolean, reason: string, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (condition()) return;
    await wait(400);
  }
  assert.fail(reason);
}

export async function verifySearch(
  env: ReturnType<typeof environment>,
  url: string,
  query: (q: string) => string,
) {
  const cookie = (await login(url, readFileSync(env.adminSecret, "utf8").trim())).headers
    .get("set-cookie")
    ?.split(";")[0];
  assert(cookie);
  const headers = { cookie, origin: url, "x-casru": "1" };
  const root = url + "/api/guilds/4";
  assert.equal(
    (
      await fetch(root, {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: '{"enabled":true}',
      })
    ).status,
    200,
  );
  const samples: string[] = [];
  async function post(channel: string) {
    const response = await fetch(root + "/channels/" + channel + "/simulate", {
      method: "POST",
      headers,
    });
    assert.equal(response.status, 200);
    assert(((await response.json()) as { saved: boolean }).saved);
    const id = query(`select id from messages where channel_id='${channel}'`);
    assert.match(id, /^\d+$/);
    const rows = query(
      `select content from message_revisions where message_id='${id}' order by revision`,
    ).split("\n");
    assert.equal(rows.length, 2);
    samples.push(...rows, query(`select author from messages where id='${id}'`));
    return { id, rows };
  }
  const empty = () => query("select count(*) from search_outbox") === "0";
  function document(id: string) {
    return JSON.parse(
      env.compose(
        "exec",
        "-T",
        "search",
        "curl",
        "-fsS",
        "http://localhost:9200/posts-v1/_doc/" + id,
      ),
    )._source;
  }
  const original = await post("401");
  await until(empty, "初回の反映が完了しません", 30000);
  assert.equal(document(original.id).current, 2);
  env.compose("stop", "search");
  const saved = await post("402");
  assert.equal(
    (
      await fetch(root + "/channels/401/messages/" + original.id + "/erasure", {
        method: "POST",
        headers,
      })
    ).status,
    200,
  );
  assert(!empty());
  env.compose("up", "--wait", "--no-deps", "--no-build", "search");
  await until(empty, "検索復帰後に依頼が残りました");
  assert.deepEqual(document(original.id), { id: original.id, erased: true });
  const live = document(saved.id);
  assert.equal(live.current, 2);
  assert.deepEqual(
    live.versions.map((v: { content: string }) => v.content),
    saved.rows,
  );
  console.log("OK: saved both versions offline and recovered without erased content");
  env.compose("pause", "search");
  let interrupted: Awaited<ReturnType<typeof post>>;
  try {
    interrupted = await post("411");
    await until(
      () =>
        query(
          `select count(*) from search_outbox where message_id='${interrupted.id}' and attempts=1 and last_failure is null and next_attempt>now()+interval '30 seconds'`,
        ) !== "0",
      "処理中の依頼なし",
      7000,
    );
    env.compose("kill", "-s", "SIGKILL", "bot");
    assert(!empty());
  } finally {
    env.compose("unpause", "search");
  }
  env.compose("up", "--no-deps", "--no-build", "--wait", "bot");
  await until(empty, "Botの再起動後に反映が完了しません");
  assert.equal(document(interrupted.id).current, 2);
  const logs = env.compose("logs", "--no-color", "bot");
  for (const sample of samples)
    assert(sample && !logs.includes(sample), "Botログに投稿データが含まれています");
  console.log("OK: claimed job recovered after SIGKILL and lease expiry, logs clean");
}
