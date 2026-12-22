import { expect } from "@playwright/test";
import { type Demo, query, read, request } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const chat = "101";
const accounting = "114";
type Gap = { from: string; to: string; places: { guildId: string; channelId: string }[] };
const time = (demo: Demo, expression: string) =>
  Date.parse(query(demo, `select to_json(${expression})#>>'{}'`));
const logged = (demo: Demo, text: string) =>
  demo.env.compose("logs", "--no-color", "bot").split(text).length - 1;
const posts = (demo: Demo) => query(demo, "select channel_id from messages");
// The limit only stops a stuck run. Every step below advances on what the bot has recorded.
const stuck = { timeout: 100000 };

Given("Botが「雑談」を保存対象として記録し続けている", async ({ demo }) => {
  await expect
    .poll(() => query(demo, "select places from capture_checkpoints"), stuck)
    .toContain(`"${chat}"`);
});
When("DBが止まり、Botが記録に失敗する", async ({ demo }) => {
  const failure = "新着の記録先への接続を再確認します";
  const before = logged(demo, failure);
  demo.env.compose("stop", "db");
  await expect.poll(() => logged(demo, failure), stuck).toBeGreaterThan(before);
});
When("DBが復帰し、Botが記録を再開する", async ({ demo }) => {
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "db");
  const recorded = "(select at from capture_checkpoints)";
  const started = time(demo, "pg_postmaster_start_time()");
  await expect.poll(() => time(demo, recorded), stuck).toBeGreaterThan(started);
});
Then("途切れた区間に「雑談」が含まれ、閲覧権限のない「会計」は含まれない", async ({ demo }) => {
  // The API reconnects on its own, so its first answers may still be errors.
  await expect
    .poll(async () => (await request(demo, "GET", "capture-gaps")).status, stuck)
    .toBe(200);
  const started = time(demo, "pg_postmaster_start_time()");
  const gaps = (await read<Gap[]>(demo, "capture-gaps")).filter(
    (g) => Date.parse(g.from) < started && Date.parse(g.to) >= started,
  );
  expect(gaps).toHaveLength(1);
  const places = gaps[0]?.places.map((p) => p.channelId);
  expect(places).toContain(chat);
  expect(places).not.toContain(accounting);
});
Then("過去の投稿の取得は始まらず、投稿は1件も保存されていない", ({ demo }) => {
  expect(query(demo, "select count(*) from backup_jobs")).toBe("0");
  expect(posts(demo)).toBe("");
});
When("「雑談」に新着が届く", async ({ demo }) => {
  // The simulated Gateway listens through PostgreSQL, so it must be back before it can deliver.
  const listening =
    "select count(distinct query) from pg_stat_activity where query ~ '^listen \"mock_(gateway|result)\"'";
  await expect.poll(() => query(demo, listening), stuck).toBe("2");
  const response = await request(demo, "POST", `guilds/1/channels/${chat}/simulate`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ saved: true });
});
Then("Botを再起動せずに、その新着だけが保存される", ({ demo }) => {
  expect(posts(demo)).toBe(chat);
  expect(logged(demo, "模擬Gatewayを開始しました")).toBe(1);
});
