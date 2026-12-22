import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { login } from "./auth.integration.ts";
import type { environment } from "./environment.ts";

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
  const read = async () => fetch(gaps, { headers: { cookie }, signal: AbortSignal.timeout(4000) });
  assert.equal((await fetch(gaps)).status, 401);
  assert.equal((await read()).status, 200);
  const messages = () => Number(query("select count(*) from messages where channel_id='102'"));
  const jobs = () => Number(query("select count(*) from backup_jobs"));
  const count = jobs();
  assert.equal(messages(), 0);
  const before = Date.now();
  env.compose("stop", "db");
  await delay(60000);
  const after = Date.now();
  env.compose("up", "--no-deps", "--wait", "db");
  let found = false;
  const deadline = Date.now() + 30000;
  type Window = { from: string; to: string; places: { guildId: string; channelId: string }[] };
  while (Date.now() < deadline && !found) {
    await delay(700);
    const response = await read().catch(() => null);
    if (response?.ok) {
      const windows = (await response.json()) as Window[];
      found = windows.some(
        (g) =>
          Date.parse(g.from) <= before + 1000 &&
          Date.parse(g.to) >= after - 1000 &&
          Date.parse(g.to) - Date.parse(g.from) >= 60000 &&
          ["102", "112"].every((id) =>
            g.places.some((p) => p.guildId === "1" && p.channelId === id),
          ) &&
          !g.places.some((p) => p.channelId === "114"),
      );
    }
  }
  assert.ok(found, "停止区間、対象のチャンネルとスレッド、権限外の除外");
  assert.equal(jobs(), count);
  assert.equal(messages(), 0);
  const post = (path: string, body?: unknown) =>
    fetch(url + "/api/" + path, {
      method: "POST",
      signal: AbortSignal.timeout(300000),
      headers: {
        origin: url,
        cookie,
        "x-casru": "1",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const live = await post("guilds/1/channels/102/simulate");
  assert.equal(live.status, 200);
  assert.equal(((await live.json()) as { saved: boolean }).saved, true);
  assert.equal(messages(), 1);
  const manual = await post("backup-jobs", {
    requestId: randomUUID(),
    limit: 2,
    selection: [{ guildId: "1", nodeId: "102" }],
  });
  assert.equal(manual.status, 202);
  for (let i = 0; i < 50 && messages() < 3; i++) await delay(400);
  assert.equal(messages(), 3);
  console.log(
    "OK: 60s database outage, affected places, automatic live recovery, manual history only",
  );
}
