import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { login } from "./auth.integration.ts";

export async function verifyHistory(url: string, password: string, query: (sql: string) => string) {
  const cookie = (await login(url, password)).headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const write = async (path: string, body: unknown, method = "PUT") => {
    const res = await fetch(`${url}/api/${path}`, {
      method,
      headers: { cookie, "x-casru": "1", origin: url, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, method === "POST" ? 202 : 200);
    return res;
  };
  await write("guilds/1", { enabled: true });
  const run = async (channel: string, limit: number | null) => {
    const requestId = randomUUID();
    await write(
      "backup-jobs",
      { requestId, selection: [{ guildId: "1", nodeId: channel }], limit },
      "POST",
    );
    const inspect = () =>
      query(
        `select channel_id,state,reason,scanned,added from backup_job_targets where job_id='${requestId}' order by channel_id`,
      );
    const deadline = Date.now() + 90000;
    let rows = inspect();
    while (Date.now() < deadline && /\|(queued|running)\|/.test(rows)) {
      await delay(500);
      rows = inspect();
    }
    assert.doesNotMatch(rows, /\|(queued|running)\|/);
    return rows;
  };
  const count = () =>
    Number(query("select count(*) from messages where guild_id='1' and channel_id='101'"));
  assert.equal(await run("101", 300), "101|completed|limit|300|300");
  assert.equal(count(), 300);
  assert.equal(await run("101", 1000), "101|completed|limit|1300|1000");
  assert.equal(count(), 1300);
  assert.equal(await run("101", 1000), "101|completed|limit|2300|1000");
  assert.equal(count(), 2300);
  assert.equal(await run("112", null), "112|completed|end|1|1");
  assert.equal(await run("111", 2), "111|completed|limit|2|2\n112|completed|end|1|0");
  const found = await run("121", 1);
  assert.equal(found, "121|completed|limit|1|1\n125|completed|limit|1|1\n126|completed|limit|1|1");
}
