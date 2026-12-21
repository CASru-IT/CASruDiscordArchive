import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { login } from "./auth.integration.ts";

export async function verifyJobRequest(
  url: string,
  password: string,
  query: (sql: string) => string,
) {
  const cookie = (await login(url, password)).headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const write = (path: string, body: unknown, method = "PUT") =>
    fetch(`${url}/api/${path}`, {
      method,
      headers: { origin: url, cookie, "x-casru": "1", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  for (const guild of ["1", "2"])
    assert.equal((await write(`guilds/${guild}`, { enabled: true })).status, 200);
  const rule = (id: string, rule: string) => write(`guilds/1/channels/${id}/rule`, { rule });
  assert.equal((await rule("110", "exclude")).status, 200);
  assert.equal((await rule("111", "include")).status, 200);
  query(
    "insert into channels (guild_id,id,parent_id,name,kind,accessible) values ('1','198',null,'空','category',true),('1','199','199','循環','channel',true)",
  );
  const node = (guildId: string, nodeId: string | null) => ({ guildId, nodeId });
  const selection = [
    node("1", "110"),
    node("1", "111"),
    node("1", "112"),
    node("2", null),
    node("1", "198"),
  ];
  const requestId = randomUUID();
  const request = (items = selection, limit: number | null = 2, id = requestId) =>
    write("backup-jobs", { requestId: id, selection: items, limit }, "POST");
  const replies = await Promise.all([
    request(),
    request([node("1", "110"), ...selection].reverse()),
  ]);
  for (const r of replies) {
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { id: requestId });
  }
  const snapshot = () =>
    query(`select row_to_json(j) from backup_jobs as j where id='${requestId}'`);
  const job = snapshot();
  const row = JSON.parse(job);
  assert.equal(row.message_limit, 2);
  assert.ok(Number.isFinite(Date.parse(row.requested_at)));
  const targets = () =>
    query(
      `select guild_id,channel_id,state,reason,scanned,added from backup_job_targets where job_id='${requestId}' order by guild_id,channel_id`,
    );
  const initial = targets();
  assert.deepEqual(initial.split("\n"), [
    "1|111|queued||0|0",
    "1|112|queued||0|0",
    "1|113|skipped|excluded|0|0",
    "1|114|skipped|denied|0|0",
    ...["201", "202", "203", "211", "212", "213", "214", "221", "222"].map(
      (id) => `2|${id}|${id === "214" ? "skipped|denied" : "queued|"}|0|0`,
    ),
  ]);
  assert.equal((await rule("111", "exclude")).status, 200);
  assert.equal((await request()).status, 202);
  assert.equal(snapshot(), job);
  assert.equal(targets(), initial);
  assert.equal((await request(selection, null)).status, 409);
  assert.equal((await request([node("2", null)])).status, 409);
  assert.equal((await request([node("1", "198")], null, randomUUID())).status, 422);
  assert.equal((await request([...selection, node("2", "299")], null, randomUUID())).status, 422);
  assert.equal(query("select count(*) from backup_jobs"), "1");
  const skipped = randomUUID();
  assert.equal((await request([node("3", "311"), node("1", "199")], null, skipped)).status, 202);
  assert.equal(query(`select message_limit is null from backup_jobs where id='${skipped}'`), "t");
  assert.equal(
    query(
      `select channel_id,reason from backup_job_targets where job_id='${skipped}' and state='skipped' order by channel_id`,
    ),
    "199|unknown\n311|disabled\n312|disabled",
  );
  return () => {
    assert.equal(snapshot(), job);
    assert.equal(targets(), initial);
  };
}
