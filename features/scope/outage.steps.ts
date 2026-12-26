import { setTimeout as delay } from "node:timers/promises";
import { expect } from "@playwright/test";
import { type Demo, query, read, request } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const chat = "101";
const accounting = "114";
const recorded = "(select at from capture_checkpoints)";
type Gap = { from: string; to: string; places: { guildId: string; channelId: string }[] };
const time = (demo: Demo, expression: string) =>
  Date.parse(query(demo, `select to_json(${expression})#>>'{}'`));
const logged = (demo: Demo, text: string) =>
  demo.env.compose("logs", "--no-color", "bot").split(text).length - 1;
const posts = (demo: Demo) => query(demo, "select channel_id from messages");

Given("Botが「雑談」を保存対象として記録し続けている", async ({ demo }) => {
  await expect
    .poll(() => query(demo, "select places from capture_checkpoints"))
    .toContain(`"${chat}"`);
});
When("DBが止まり、Botが記録に失敗する", async ({ demo }) => {
  const failure = "新着の記録先への接続を再確認します";
  const before = logged(demo, failure);
  demo.env.compose("stop", "db");
  await expect.poll(() => logged(demo, failure)).toBeGreaterThan(before);
});
When("DBが復帰し、Botが記録を再開する", async ({ demo }) => {
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "db");
  const started = time(demo, "pg_postmaster_start_time()");
  await expect.poll(() => time(demo, recorded)).toBeGreaterThan(started);
});
// A slow machine may add further gaps after the recovery. Exactly one spans the restart itself.
async function expectGap(demo: Demo) {
  const started = time(demo, "pg_postmaster_start_time()");
  const gaps = (await read<Gap[]>(demo, "capture-gaps")).filter(
    (g) => Date.parse(g.from) < started && Date.parse(g.to) >= started,
  );
  expect(gaps).toHaveLength(1);
  const places = gaps[0]?.places.map((p) => p.channelId);
  expect(places).toContain(chat);
  expect(places).not.toContain(accounting);
}
Then("途切れた区間に「雑談」が含まれ、閲覧権限のない「会計」は含まれない", async ({ demo }) => {
  // The API reconnects on its own, so its first answers may still be errors.
  await expect.poll(async () => (await request(demo, "GET", "capture-gaps")).status).toBe(200);
  await expectGap(demo);
});
const requests = (demo: Demo) => query(demo, "select count(*) from backup_jobs");
Then("過去の投稿の取得は始まらず、投稿は1件も保存されていない", async ({ demo }) => {
  // Look only after the bot has recorded once more, so anything the gap triggered had its turn.
  const before = time(demo, recorded);
  await expect.poll(() => time(demo, recorded)).toBeGreaterThan(before);
  expect(requests(demo)).toBe("0");
  expect(posts(demo)).toBe("");
});
When("「雑談」に新着が届く", async ({ demo }) => {
  // The simulated Gateway listens through PostgreSQL, so it must be back before it can deliver.
  // The bot and the API each listen on one connection; its last channel varies after reconnects.
  const listening =
    "select count(*) from pg_stat_activity where query ~ '^listen \"(mock_gateway|mock_result|archive_changes)\"'";
  await expect.poll(() => query(demo, listening)).toBe("2");
  const response = await request(demo, "POST", `guilds/1/channels/${chat}/simulate`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ saved: true });
});
Then("Botを再起動せずに、その新着だけが保存され、区間も残っている", async ({ demo }) => {
  // An open screen learns of changes again: a change made now moves what the API answers.
  await expect
    .poll(async () => {
      const before = await read<{ version: string }>(demo, "changes");
      query(demo, "update guilds set name = name");
      await delay(500);
      return (await read<{ version: string }>(demo, "changes")).version !== before.version;
    })
    .toBe(true);
  expect(posts(demo)).toBe(chat);
  expect(requests(demo)).toBe("0");
  await expectGap(demo);
  expect(logged(demo, "模擬Gatewayを開始しました")).toBe(1);
});
