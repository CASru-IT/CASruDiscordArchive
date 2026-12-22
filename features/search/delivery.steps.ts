import { expect } from "@playwright/test";
import { holdIndexing, indexingHeld } from "../../tools/hold.integration.ts";
import { type Demo, query, read, request } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const place = "guilds/1/channels/101/messages";
const index = "http://localhost:9200/posts-v1";
const curl = (demo: Demo, ...args: string[]) =>
  demo.env.compose("exec", "-T", "search", "curl", "-sS", ...args);
const waiting = (demo: Demo) => Number(query(demo, "select count(*) from search_outbox"));
const target = (demo: Demo) => {
  if (!demo.messageId) throw Error("対象の投稿がありません");
  return demo.messageId;
};
const document = (demo: Demo) => JSON.parse(curl(demo, `${index}/_doc/${target(demo)}`))._source;
const expectDelivered = (demo: Demo) => expect.poll(() => waiting(demo)).toBe(0);

// The search image shares the worker's tag, so later scenarios reuse the cached build.
// Building again would replace a running search container.
const build = (demo: Demo) => demo.env.compose("build", "search");
async function connect(demo: Demo) {
  demo.url = await demo.env.up(demo.image, ["web", "search"]);
}
type Version = { content: string };
async function post(demo: Demo) {
  expect((await request(demo, "POST", "guilds/1/channels/101/simulate")).status).toBe(200);
  const [saved] = await read<{ id: string }[]>(demo, place);
  demo.messageId = saved?.id ?? null;
}
const versions = (demo: Demo) => read<Version[]>(demo, `${place}/${target(demo)}`);

Given("検索索引へ投稿を反映できる", async ({ demo }) => {
  build(demo);
  await connect(demo);
  // The index exists before the bot has checked it. Stopping search in between blocks every write.
  await expect
    .poll(() => query(demo, "select initialized from search_indexes where state='active'"))
    .toBe("t");
});
Given("検索が止まっている", ({ demo }) => {
  demo.env.compose("stop", "--timeout", "5", "search");
});
When("「雑談」に新着が届き、続けて編集される", ({ demo }) => post(demo));
Then("投稿の2つの版を読め、検索への反映待ちが残る", async ({ demo }) => {
  expect(await versions(demo)).toHaveLength(2);
  expect(waiting(demo)).toBeGreaterThan(0);
});
When("検索が復帰する", ({ demo }) => {
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "search");
});
Then("反映待ちがなくなり、検索索引の投稿に2つの版がそろう", async ({ demo }) => {
  await expectDelivered(demo);
  const saved = await versions(demo);
  expect(saved).toHaveLength(2);
  const indexed = document(demo);
  expect(indexed).toMatchObject({ id: demo.messageId, erased: false, current: 2 });
  expect(indexed.versions.map((v: Version) => v.content).sort()).toEqual(
    saved.map((v) => v.content).sort(),
  );
});

Given("「雑談」の投稿が検索索引に反映されている", async ({ demo }) => {
  await post(demo);
  await expectDelivered(demo);
  expect(document(demo)).toMatchObject({ id: demo.messageId, erased: false });
});
When("管理者がその「雑談」の投稿を本人依頼で削除する", async ({ demo }) => {
  expect((await request(demo, "POST", `${place}/${target(demo)}/erasure`)).status).toBe(200);
});
Then("反映待ちがなくなり、検索索引には投稿の番号と消去済みの印だけが残る", async ({ demo }) => {
  await expectDelivered(demo);
  expect(document(demo)).toEqual({ id: demo.messageId, erased: true });
});

const interrupted = (demo: Demo) =>
  query(demo, "select count(*) from search_outbox where attempts=1 and last_failure is null");
Given("「雑談」の投稿を検索索引へ反映している途中である", async ({ demo }) => {
  holdIndexing(demo.env);
  await post(demo);
  await expect.poll(() => indexingHeld(demo.env)).toBe(true);
});
When("Botが強制終了する", ({ demo }) => {
  demo.env.compose("kill", "-s", "SIGKILL", "bot");
});
Then("検索への反映待ちが残る", ({ demo }) => {
  // Other requests wait behind it, so look for the interrupted one itself.
  expect(interrupted(demo)).toBe("1");
});
When("Botを再起動し、前の処理の持ち時間が過ぎる", ({ demo }) => {
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "bot");
  query(demo, "update search_outbox set next_attempt=now()");
});

When("検索への反映に失敗する", async ({ demo }) => {
  await expect
    .poll(() =>
      Number(query(demo, "select count(*) from search_outbox where last_failure='write'")),
    )
    .toBeGreaterThan(0);
});
Then("Botのログから失敗したことは分かるが、本文と投稿者は含まれない", async ({ demo }) => {
  const logs = demo.env.compose("logs", "--no-color", "bot");
  // A failed preparation logs a different message, so require the record of the failed write.
  expect(logs).toMatch(/検索更新失敗 \{ kind: '\w+', status: (?:null|\d+), sequence: '\d+' \}/);
  const [saved] = await read<{ author: string }[]>(demo, place);
  const secrets = [saved?.author, ...(await versions(demo)).map((v) => v.content)];
  expect(secrets).toHaveLength(3);
  for (const text of secrets) {
    expect(text).toBeTruthy();
    expect(logs.includes(text ?? "")).toBe(false);
  }
});

Given("定義の違う検索索引が作られている", async ({ demo }) => {
  demo.env.compose("stop", "--timeout", "3", "bot");
  build(demo);
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "search");
  expect(curl(demo, "-f", "-X", "PUT", index)).toContain('"acknowledged":true');
  await connect(demo);
});
Then("反映を一度も試さずに待ち、検索索引には何も書き込まない", async ({ demo }) => {
  // Each rejected definition is logged. Two more prove that the worker looked again after the post.
  const rejected = () =>
    demo.env
      .compose("logs", "--no-color", "bot")
      .split("検索更新の準備または依頼処理を再試行します").length;
  const before = rejected();
  await expect.poll(rejected).toBeGreaterThanOrEqual(before + 2);
  expect(waiting(demo)).toBeGreaterThan(0);
  expect(query(demo, "select max(attempts) from search_outbox")).toBe("0");
  expect(JSON.parse(curl(demo, "-X", "POST", `${index}/_refresh`))._shards.failed).toBe(0);
  expect(JSON.parse(curl(demo, `${index}/_count`)).count).toBe(0);
});
When("定義の違う検索索引を取り除く", ({ demo }) => {
  expect(curl(demo, "-f", "-X", "DELETE", index)).toContain('"acknowledged":true');
});
