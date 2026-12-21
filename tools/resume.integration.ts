import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { JobProgress } from "@casru/backfill";
import { login } from "./auth.integration.ts";
import type { environment } from "./environment.ts";

export async function verifyResume(
  env: ReturnType<typeof environment>,
  url: string,
  query: (sql: string) => string,
) {
  const cookie = (await login(url, readFileSync(env.adminSecret, "utf8").trim())).headers
    .get("set-cookie")
    ?.split(";")[0];
  assert.ok(cookie);
  const send = (path: string, method: string, body?: unknown) =>
    fetch(`${url}/api/${path}`, {
      method,
      headers: {
        origin: url,
        cookie,
        "x-casru": "1",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const id = randomUUID();
  const resume = () => send(`backup-jobs/${id}/resume`, "POST");
  const inspect = async () => {
    const response = await send("backup-jobs", "GET");
    assert.equal(response.status, 200);
    const job = ((await response.json()) as JobProgress[]).find((job) => job.id === id);
    assert.ok(job);
    return job;
  };
  env.compose("stop", "bot");
  const check = (file: string) =>
    env.compose(
      "exec",
      "-T",
      "-e",
      "APP_ENV=verify",
      "api",
      "node",
      `tools/${file}.integration.ts`,
    );
  check("fencing");
  check("capture-race");
  assert.equal((await send("guilds/2", "PUT", { enabled: true })).status, 200);
  const selection = ["221", "222"].map((nodeId) => ({ guildId: "2", nodeId }));
  assert.equal(
    (await send("backup-jobs", "POST", { requestId: id, selection, limit: 10000 })).status,
    202,
  );
  assert.equal((await resume()).status, 409);
  check("interrupt");
  const position = () =>
    query(
      `select before_id,scanned,added from backup_job_targets where job_id='${id}' and channel_id='221'`,
    );
  const saved = position();
  assert.match(saved, /^\d+\|6000\|6000$/);
  const start = (await inspect()).requestedAt;
  query(
    `update backup_jobs set lease_until=clock_timestamp()-interval '1 second' where id='${id}'`,
  );
  env.compose("restart", "--no-deps", "api");
  env.compose("up", "--no-deps", "--wait", "bot", "api");
  // A fresh worker must have an opportunity to poll, including the unstarted siblings.
  await delay(1800);
  const paused = await inspect();
  assert.equal(paused.state, "interrupted");
  assert.equal(paused.limit, 10000);
  assert.equal(paused.requestedAt, start);
  assert.equal(position(), saved);
  assert.deepEqual(
    paused.targets.map((t) => [t.channelId, t.state, t.added]),
    [
      ["221", "interrupted", 6000],
      ["222", "queued", 0],
      ["225", "queued", 0],
      ["226", "queued", 0],
    ],
  );
  assert.equal((await send("guilds/2/channels/222/rule", "PUT", { rule: "exclude" })).status, 200);
  assert.deepEqual(
    (await Promise.all([resume(), resume()])).map((r) => r.status).sort(),
    [202, 409],
  );
  let result = await inspect();
  const deadline = Date.now() + 120000;
  while (["queued", "running"].includes(result.state) && Date.now() < deadline) {
    await delay(500);
    result = await inspect();
  }
  assert.equal(result.state, "partial");
  assert.equal(result.requestedAt, start);
  assert.equal(result.limit, 10000);
  assert.deepEqual(
    result.targets.map((t) => [t.channelId, t.reason, t.scanned, t.added]),
    [
      ["221", "limit", 10000, 10000],
      ["222", "excluded", 0, 0],
      ["225", "end", 12, 12],
      ["226", "end", 12, 12],
    ],
  );
  assert.equal(query("select count(*) from messages where channel_id='221'"), "10000");
  assert.equal((await resume()).status, 409);
  assert.equal((await send(`backup-jobs/${randomUUID()}/resume`, "POST")).status, 404);
  console.log("OK: stopped at 6000, resumed once, stored 4000 more, excluded a sibling");
}
