import { randomUUID } from "node:crypto";
import type { JobProgress } from "@casru/backfill";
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
const notice = "102";
const minutes = "111";
const consultation = "113";
const development = "121";
const post = "9302";
const storedFiles = (demo: Demo) =>
  inBot(demo, "node", "-p", "require('node:fs').readdirSync('/attachments').length");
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
const channels: Record<string, string> = { 雑談: chat, お知らせ: notice, 議事録: minutes };
When("Botを起動し、後から出した「{word}」の依頼が完了する", async ({ demo }, name: string) => {
  const channel = channels[name];
  if (!channel) throw Error(`未知のチャンネル: ${name}`);
  startBot(demo);
  // The bot can only reach this request after passing over the interrupted one.
  const later = await finishedJob(demo, await requestHistory(demo, [channel], 1));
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
When("保存先に空きがない状態で「議事録」の投稿を手動取得する", ({ demo }) => {
  capture(demo, "full");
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
Then("本文は読め、添付は容量不足で未保存と分かる", async ({ demo }) => {
  await expectMissing(demo, "full");
  expect(
    await read<{ id: string; content: string }[]>(demo, `guilds/1/channels/${minutes}/messages`),
  ).toMatchObject([{ id: post, content: "添付のある投稿" }]);
  expect(storedFiles(demo)).toBe("0");
  expect(await read(demo, "attachment-cleanup")).toEqual({ pending: 0 });
});
Then("版を増やさずに添付を開ける", ({ demo }) => expectSaved(demo));

async function failBackfill(
  demo: Demo,
  selected: string[],
  limit: number | null,
  mode: "denied" | "connection" | "expired",
  channel: string,
  failAfter: number,
) {
  demo.env.compose("stop", "--timeout", "3", "bot");
  demo.jobId = await requestHistory(demo, selected, limit);
  demo.env.compose(
    ...["exec", "-T", "-e", "APP_ENV=verify", "api"],
    ...["node", "tools/interrupt.integration.ts", channel, mode, String(failAfter)],
  );
}
When("「雑談」と「議事録」を200件ずつ手動取得し、「雑談」の途中で権限を失う", ({ demo }) =>
  failBackfill(demo, [chat, minutes], 200, "denied", chat, 1),
);
Then(
  "「雑談」は100件を保存したところで権限不足と示され、「議事録」は12件を保存して終わる",
  async ({ demo }) => {
    expect(await target(demo, chat)).toMatchObject({
      state: "skipped",
      reason: "denied",
      scanned: 100,
      added: 100,
    });
    expect(await target(demo, minutes)).toMatchObject({
      state: "completed",
      reason: "end",
      scanned: 12,
      added: 12,
    });
    expect(saved(demo, chat)).toBe(100);
    expect(saved(demo, minutes)).toBe(12);
  },
);
Then("依頼は一部取得のまま終わり、再開は拒否される", async ({ demo }) => {
  expect((await readJob(demo, jobId(demo))).state).toBe("partial");
  expect((await request(demo, "POST", `backup-jobs/${jobId(demo)}/resume`)).status).toBe(409);
});

When("「雑談」と「議事録」を200件ずつ手動取得し、「雑談」の途中で接続を失う", ({ demo }) =>
  failBackfill(demo, [chat, minutes], 200, "connection", chat, 1),
);
Then("「雑談」は100件を保存したところで中断と示され、「議事録」には進まない", async ({ demo }) => {
  const job = await readJob(demo, jobId(demo));
  expect(job.state).toBe("interrupted");
  expect(await target(demo, chat)).toMatchObject({
    state: "interrupted",
    reason: "interrupted",
    scanned: 100,
    added: 100,
  });
  expect(await target(demo, minutes)).toMatchObject({
    state: "queued",
    reason: null,
    scanned: 0,
    added: 0,
  });
  expect(saved(demo, chat)).toBe(100);
  expect(saved(demo, minutes)).toBe(0);
});
Then("依頼は中断のままで、「雑談」は100件、「議事録」は0件のままである", async ({ demo }) => {
  expect((await readJob(demo, jobId(demo))).state).toBe("interrupted");
  expect(saved(demo, chat)).toBe(100);
  expect(saved(demo, minutes)).toBe(0);
});
When("管理者が中断した依頼の再開を同時に2回送る", async ({ demo, counts, statuses }) => {
  const id = jobId(demo);
  const generation = () =>
    Number(query(demo, `select generation from backup_jobs where id='${id}'`));
  const before = generation();
  const replies = await Promise.all([
    request(demo, "POST", `backup-jobs/${id}/resume`),
    request(demo, "POST", `backup-jobs/${id}/resume`),
  ]);
  expect((await finishedJob(demo, id)).state).toBe("completed");
  counts.push(before, generation());
  statuses.push(...replies.map((r) => r.status).sort((a, b) => a - b));
});
Then(
  "再開は1回だけ受け付けてもう1回は競合になり、「雑談」は200件、「議事録」は12件で完了する",
  async ({ demo, counts, statuses }) => {
    expect(statuses).toEqual([202, 409]);
    // Accepted once (+1) and claimed once by the running bot (+1).
    expect(counts[1]).toBe((counts[0] ?? 0) + 2);
    expect(await target(demo, chat)).toMatchObject({
      state: "completed",
      reason: "limit",
      scanned: 200,
      added: 200,
    });
    expect(await target(demo, minutes)).toMatchObject({
      state: "completed",
      reason: "end",
      scanned: 12,
      added: 12,
    });
    expect(saved(demo, chat)).toBe(200);
    expect(saved(demo, minutes)).toBe(12);
  },
);

When("「お知らせ」の手動取得で実行期限が切れた後に応答が届く", ({ demo }) =>
  failBackfill(demo, [notice], null, "expired", notice, 0),
);
Then("投稿は保存されずに依頼が中断と示される", async ({ demo }) => {
  expect((await readJob(demo, jobId(demo))).state).toBe("interrupted");
  expect(await target(demo, notice)).toMatchObject({
    state: "interrupted",
    reason: "interrupted",
    scanned: 0,
    added: 0,
  });
  expect(saved(demo, notice)).toBe(0);
});
When("Botを起動して管理者が依頼を再開し完了する", async ({ demo }) => {
  startBot(demo);
  expect((await resume(demo)).state).toBe("completed");
});
Then("「お知らせ」に12件が保存されて完了する", async ({ demo }) => {
  expect(await target(demo, notice)).toMatchObject({
    state: "completed",
    reason: "end",
    scanned: 12,
    added: 12,
  });
  expect(saved(demo, notice)).toBe(12);
});

When(
  "存在しない場所を含む依頼、空のカテゴリだけの依頼、全対象が対象外の依頼を送る",
  async ({ demo, statuses }) => {
    query(
      demo,
      "insert into channels (guild_id,id,parent_id,name,kind,accessible) values ('1','198',null,'空のカテゴリ','category',true)",
    );
    const missing = await request(demo, "POST", "backup-jobs", {
      requestId: randomUUID(),
      selection: [
        { guildId: "1", nodeId: minutes },
        { guildId: "1", nodeId: "999" },
      ],
      limit: 10,
    });
    const empty = await request(demo, "POST", "backup-jobs", {
      requestId: randomUUID(),
      selection: [{ guildId: "1", nodeId: "198" }],
      limit: 10,
    });
    expect(query(demo, "select count(*) from backup_jobs")).toBe("0");
    expect(query(demo, "select count(*) from backup_job_targets")).toBe("0");
    const skippedId = randomUUID();
    demo.jobId = skippedId;
    const skipped = await request(demo, "POST", "backup-jobs", {
      requestId: skippedId,
      selection: [
        { guildId: "1", nodeId: "114" },
        { guildId: "3", nodeId: "311" },
      ],
      limit: null,
    });
    expect(await skipped.json()).toEqual({ id: skippedId });
    statuses.push(missing.status, empty.status, skipped.status);
  },
);
Then(
  "無効な選択の2件は拒否されて残らず、全対象外の依頼は一部取得として受け付ける",
  async ({ demo, statuses }) => {
    expect(statuses).toEqual([422, 422, 202]);
    const jobs = await read<JobProgress[]>(demo, "backup-jobs");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      id: jobId(demo),
      state: "partial",
      limit: null,
      targets: [
        { guildId: "1", channelId: "114", state: "skipped", reason: "denied" },
        { guildId: "3", channelId: "311", state: "skipped", reason: "disabled" },
        { guildId: "3", channelId: "312", state: "skipped", reason: "disabled" },
      ],
    });
    expect((await request(demo, "POST", `backup-jobs/${jobId(demo)}/resume`)).status).toBe(409);
  },
);

When(
  "同じ依頼番号で順序違いの同時再送と設定変更後の再送を送り、続けて件数や選択を変えて送る",
  async ({ demo, statuses }) => {
    const requestId = randomUUID();
    demo.jobId = requestId;
    const firstSelection = [
      { guildId: "1", nodeId: minutes },
      { guildId: "1", nodeId: consultation },
    ];
    const reordered = [
      { guildId: "1", nodeId: consultation },
      { guildId: "1", nodeId: minutes },
      { guildId: "1", nodeId: minutes },
    ];
    const replies = await Promise.all([
      request(demo, "POST", "backup-jobs", { requestId, selection: firstSelection, limit: 12 }),
      request(demo, "POST", "backup-jobs", { requestId, selection: reordered, limit: 12 }),
    ]);
    for (const reply of replies) expect(await reply.json()).toEqual({ id: requestId });
    expect((await finishedJob(demo, requestId)).state).toBe("completed");
    const snapshot = () =>
      [
        query(demo, `select row_to_json(j) from backup_jobs as j where id='${requestId}'`),
        query(
          demo,
          `select channel_id,state,reason,scanned,added from backup_job_targets where job_id='${requestId}' order by channel_id`,
        ),
      ].join("\n");
    const beforeChange = snapshot();
    expect(
      (await request(demo, "PUT", `guilds/1/channels/${consultation}/rule`, { rule: "exclude" }))
        .status,
    ).toBe(200);
    const afterChange = await request(demo, "POST", "backup-jobs", {
      requestId,
      selection: firstSelection,
      limit: 12,
    });
    expect(await afterChange.json()).toEqual({ id: requestId });
    expect(snapshot()).toBe(beforeChange);
    const changedLimit = await request(demo, "POST", "backup-jobs", {
      requestId,
      selection: firstSelection,
      limit: 1,
    });
    const changedSelection = await request(demo, "POST", "backup-jobs", {
      requestId,
      selection: [{ guildId: "1", nodeId: minutes }],
      limit: 12,
    });
    statuses.push(
      replies[0]?.status ?? 0,
      replies[1]?.status ?? 0,
      afterChange.status,
      changedLimit.status,
      changedSelection.status,
    );
  },
);
Then(
  "同じ内容の再送は最初の依頼のまま受け付け、件数や選択を変えた再送は競合で拒否される",
  async ({ demo, statuses }) => {
    expect(statuses).toEqual([202, 202, 202, 409, 409]);
    const jobs = await read<JobProgress[]>(demo, "backup-jobs");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: jobId(demo), limit: 12, state: "completed" });
    expect(saved(demo, minutes)).toBe(12);
    expect(saved(demo, consultation)).toBe(12);
  },
);
