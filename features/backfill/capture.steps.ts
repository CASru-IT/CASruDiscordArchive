import { expect } from "@playwright/test";
import {
  type Demo,
  fetchHistory,
  finishedJob,
  inBot,
  query,
  read,
  readJob,
  request,
  requestHistory,
  stopTransfer,
} from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const chat = "101";
const minutes = "111";
const consultation = "113";
const development = "121";
const post = "9302";
const saved = (demo: Demo, channel: string) =>
  Number(query(demo, `select count(*) from messages where channel_id='${channel}'`));
const jobId = (demo: Demo) => {
  if (!demo.jobId) throw Error("依頼がありません");
  return demo.jobId;
};
const target = async (demo: Demo, channel: string) =>
  (await readJob(demo, jobId(demo))).targets.find((t) => t.channelId === channel);

When("「雑談」を300件、1000件、1000件の順に手動取得する", async ({ demo, counts }) => {
  for (const limit of [300, 1000, 1000]) {
    demo.jobId = (await fetchHistory(demo, chat, limit)).id;
    counts.push(saved(demo, chat));
  }
});
Then("保存した投稿は順に300件、1300件、2300件になる", ({ counts }) => {
  expect(counts).toEqual([300, 1300, 2300]);
});
Then("最後の依頼は2300件を走査し、1000件を追加したと分かる", async ({ demo }) => {
  expect(await target(demo, chat)).toMatchObject({ scanned: 2300, added: 1000, reason: "limit" });
});

When("「開発」を1件ずつ手動取得する", async ({ demo }) => {
  await fetchHistory(demo, development, 1);
});
Then(
  "「開発」と過去のスレッド「過去の企画」「準備メモ」に1件ずつ保存されている",
  async ({ demo }) => {
    for (const channel of [development, "125", "126"])
      expect(await read(demo, `guilds/1/channels/${channel}/messages`)).toHaveLength(1);
  },
);

// Stop an isolated worker right after it commits a page, then let its lease lapse.
async function interrupt(demo: Demo, channels: string[]) {
  const before = saved(demo, chat);
  demo.env.compose("stop", "--timeout", "3", "bot");
  demo.jobId = await requestHistory(demo, channels, 1000);
  demo.env.compose(
    ...["exec", "-T", "-e", "APP_ENV=verify", "api"],
    ...["node", "tools/interrupt.integration.ts", chat, "300"],
  );
  query(
    demo,
    `update backup_jobs set lease_until=clock_timestamp()-interval '1 second' where id='${demo.jobId}'`,
  );
  expect(before).toBe(0);
  expect(saved(demo, chat)).toBe(300);
}
const startBot = (demo: Demo) =>
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "bot");
async function resume(demo: Demo) {
  expect((await request(demo, "POST", `backup-jobs/${jobId(demo)}/resume`)).status).toBe(202);
  return finishedJob(demo, jobId(demo));
}
Given("「雑談」を1000件取得する依頼が、300件を保存した時点で途切れている", ({ demo }) =>
  interrupt(demo, [chat]),
);
Given(
  "「雑談」「議事録」「運営相談」を1000件ずつ取得する依頼が、300件を保存した時点で途切れている",
  ({ demo }) => interrupt(demo, [chat, minutes, consultation]),
);
When("Botを起動し、後から出した「議事録」の依頼が完了する", async ({ demo }) => {
  startBot(demo);
  // The bot can only reach this request after passing over the interrupted one.
  const later = await finishedJob(demo, await requestHistory(demo, [minutes], 1));
  expect(later.state).toBe("completed");
});
Then("依頼は中断のままで、保存した投稿は300件から増えない", async ({ demo }) => {
  const job = await readJob(demo, jobId(demo));
  expect(job.state).toBe("interrupted");
  expect(job.targets).toMatchObject([{ channelId: chat, scanned: 300, added: 300 }]);
  expect(saved(demo, chat)).toBe(300);
});
When("管理者が依頼を再開する", async ({ demo }) => {
  expect((await resume(demo)).state).toBe("completed");
});
Then("走査数、追加数、保存した投稿はいずれも1000件になる", async ({ demo }) => {
  expect(await target(demo, chat)).toMatchObject({ scanned: 1000, added: 1000, reason: "limit" });
  expect(saved(demo, chat)).toBe(1000);
});
When("管理者が「議事録」の1件を本人依頼で削除し、「運営相談」を除外する", async ({ demo }) => {
  const path = `guilds/1/channels/${minutes}/messages/${demo.messageId}/erasure`;
  expect((await request(demo, "POST", path)).status).toBe(200);
  const rule = `guilds/1/channels/${consultation}/rule`;
  expect((await request(demo, "PUT", rule, { rule: "exclude" })).status).toBe(200);
});
When("Botを起動して管理者が依頼を再開する", async ({ demo }) => {
  startBot(demo);
  expect((await resume(demo)).state).toBe("partial");
});
Then(
  "「雑談」は1000件になり、「議事録」は消した1件を除く11件のままである",
  async ({ demo, archivedPosts }) => {
    expect(saved(demo, chat)).toBe(1000);
    expect(await read(demo, `guilds/1/channels/${minutes}/messages`)).toEqual(
      archivedPosts.filter((p) => p.id !== demo.messageId),
    );
    expect(saved(demo, minutes)).toBe(11);
    expect(await target(demo, minutes)).toMatchObject({ scanned: 12, added: 0, reason: "end" });
  },
);
Then("「運営相談」には保存せず、除外が理由だと分かる", async ({ demo }) => {
  expect(saved(demo, consultation)).toBe(0);
  expect(await target(demo, consultation)).toMatchObject({ state: "skipped", reason: "excluded" });
});

type Version = { content: string; attachments: { id: string; status: string }[] };
const path = `guilds/1/channels/${minutes}/messages/${post}`;
const capture = (demo: Demo, action = "capture") =>
  inBot(demo, "node", "tools/transfer.integration.ts", action, minutes, post);
async function setLimit(demo: Demo, maxBytes: number) {
  const policy = { maxBytes, excludedExtensions: [] };
  expect((await request(demo, "PUT", "attachment-policy", policy)).status).toBe(200);
}
async function expectMissing(demo: Demo, status: string) {
  expect(await read<Version[]>(demo, path)).toMatchObject([
    { content: "添付のある投稿", attachments: [{ id: "11", status }] },
  ]);
  expect((await request(demo, "GET", `${path}/attachments/11`)).status).toBe(404);
}
async function expectSaved(demo: Demo) {
  expect(await read<Version[]>(demo, path)).toMatchObject([
    { attachments: [{ id: "11", status: "saved" }] },
  ]);
  const file = await request(demo, "GET", `${path}/attachments/11`);
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("AB");
}
Given("添付の上限を1バイトにしている", ({ demo }) => setLimit(demo, 1));
When("2バイトの添付がある「議事録」の投稿を手動取得する", ({ demo }) => {
  capture(demo);
});
Given("2バイトの添付がある「議事録」の投稿を手動取得で保存している", async ({ demo }) => {
  capture(demo);
  await expectSaved(demo);
});
When("添付の上限を1バイトに下げて同じ投稿を手動取得する", async ({ demo }) => {
  await setLimit(demo, 1);
  capture(demo);
});
When("添付の上限を2バイトに上げて同じ投稿を手動取得する", async ({ demo }) => {
  await setLimit(demo, 2);
  capture(demo);
});
When("添付の転送が失敗する状態で「議事録」の投稿を手動取得する", ({ demo }) => {
  capture(demo, "fail");
});
When("転送が途切れた後にBotを再起動する", ({ demo }) => {
  stopTransfer(demo);
  demo.env.compose("restart", "--timeout", "3", "bot");
  startBot(demo);
});
When("転送できる状態で同じ投稿を手動取得する", ({ demo }) => {
  capture(demo);
});
Then("本文は読め、添付はサイズ超過で未保存と分かる", ({ demo }) => expectMissing(demo, "oversize"));
Then("本文は読め、添付は転送失敗で未保存と分かる", ({ demo }) => expectMissing(demo, "failed"));
Then("本文は読め、添付は中断で未保存と分かる", ({ demo }) => expectMissing(demo, "interrupted"));
Then("版を増やさずに添付を開ける", ({ demo }) => expectSaved(demo));
