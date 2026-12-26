import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { login } from "./auth.integration.ts";
import type { environment } from "./environment.ts";
import { until } from "./until.integration.ts";

export async function verifyGaps(
  env: ReturnType<typeof environment>,
  url: string,
  query: (sql: string) => string,
) {
  const cookie = (await login(url, readFileSync(env.adminSecret, "utf8").trim())).headers
    .get("set-cookie")
    ?.split(";")[0];
  assert.ok(cookie);
  const gaps = url + "/api/capture-gaps";
  const read = async () => fetch(gaps, { headers: { cookie } });
  assert.equal((await fetch(gaps)).status, 401);
  assert.equal((await read()).status, 200);
  const messages = () => Number(query("select count(*) from messages where channel_id='102'"));
  const jobs = () => Number(query("select count(*) from backup_jobs"));
  const count = jobs();
  assert.equal(messages(), 0);
  // The bot reports a failed record, and the listeners show up in the database once they are back.
  const failures = () =>
    env.compose("logs", "--no-color", "bot").split("新着の記録先への接続を再確認します").length - 1;
  // The bot and the API each listen on one connection; its last channel varies after reconnects.
  const listeners = () =>
    query(
      "select count(*) from pg_stat_activity where query ~ '^listen \"(mock_gateway|mock_result|archive_changes)\"'",
    );
  assert.equal(listeners(), "2");
  const failed = failures();
  const before = Date.parse(query("select to_json(at)#>>'{}' from capture_checkpoints"));
  assert.ok(Number.isFinite(before));
  env.compose("stop", "db");
  await until(() => failures() > failed, "DBの停止中に新着の記録が失敗する");
  env.compose("up", "--no-deps", "--wait", "db");
  const started = Date.parse(query("select to_json(pg_postmaster_start_time())#>>'{}'"));
  type Window = { from: string; to: string; places: { guildId: string; channelId: string }[] };
  // A slow machine may add further gaps after the recovery. Only one spans the restart itself.
  const spans = (g: Window) => Date.parse(g.from) < started && Date.parse(g.to) >= started;
  let windows: Window[] = [];
  await until(async () => {
    const response = await read().catch(() => null);
    if (response?.ok) windows = (await response.json()) as Window[];
    return windows.some(spans);
  }, "DBの復帰後に停止区間が記録される");
  const outages = windows.filter(spans);
  assert.equal(outages.length, 1);
  const [outage] = outages;
  assert.ok(outage);
  assert.ok(Date.parse(outage.from) >= before, "最後に記録できた時刻から始まる");
  const listed = (id: string) => outage.places.some((p) => p.guildId === "1" && p.channelId === id);
  assert.ok(listed("102") && listed("112"), "対象のチャンネルとスレッド");
  assert.ok(!outage.places.some((p) => p.channelId === "114"), "権限外の除外");
  assert.equal(jobs(), count);
  assert.equal(messages(), 0);
  const post = (path: string, body?: unknown) =>
    fetch(url + "/api/" + path, {
      method: "POST",
      headers: {
        origin: url,
        cookie,
        "x-casru": "1",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  await until(() => listeners() === "2", "模擬Gatewayの購読が両側で戻る");
  const live = await post("guilds/1/channels/102/simulate");
  assert.equal(live.status, 200);
  assert.equal(((await live.json()) as { saved: boolean }).saved, true);
  assert.equal(messages(), 1);
  const requestId = randomUUID();
  const manual = await post("backup-jobs", {
    requestId,
    limit: 2,
    selection: [{ guildId: "1", nodeId: "102" }],
  });
  assert.equal(manual.status, 202);
  await until(
    () =>
      query(
        `select count(*) from backup_job_targets where job_id='${requestId}' and state in ('queued','running')`,
      ) === "0",
    "手動取得が終わる",
  );
  assert.equal(messages(), 3);
  console.log("OK: database outage, affected places, automatic live recovery, manual history only");
}
