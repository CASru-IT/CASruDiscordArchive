import { randomUUID } from "node:crypto";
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
} from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

const beforeStop = new WeakMap<Demo, Set<string>>();
const positions = new WeakMap<Demo, string>();
const location = "guilds/1/channels/101";
async function incoming(demo: Demo, levels: number[], saved = true) {
  inBot(
    demo,
    "node",
    "-e",
    `const fs=require("node:fs");fs.writeFileSync("/attachments/usage.tmp",process.argv[1]);fs.renameSync("/attachments/usage.tmp","/attachments/usage.json")`,
    JSON.stringify(levels),
  );
  const result = await request(demo, "POST", `${location}/simulate`);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ saved });
}
const counts = (demo: Demo) =>
  query(
    demo,
    `select (select count(*) from messages where channel_id='101'),(select count(*) from attachments where status='saved'),(select count(*) from attachments where status='full')`,
  );
const status = (demo: Demo) => read(demo, "capacity");
const snapshot = (demo: Demo) =>
  query(
    demo,
    "select m.id,r.content,coalesce(a.storage_key::text,'') from messages m join message_revisions r on r.message_id=m.id left join attachments a on a.message_id=m.id where m.channel_id='101' order by m.id,r.revision",
  );
When("DBの使用率が80%になり、新着が届く", async ({ demo }) => {
  await incoming(demo, [80, 30, 30]);
});
Then("DBの警告が出て本文と添付を保存する", async ({ demo }) => {
  expect(counts(demo)).toBe("1|1|0");
  expect(await status(demo)).toMatchObject({ level: "warning", source: "db" });
  demo.jobId = (await fetchHistory(demo, "102", 1)).id;
});
When("添付の使用率が90%になり、新着が届く", async ({ demo }) => {
  await incoming(demo, [80, 90, 30]);
});
Then("添付の制限が表示され、新着本文だけを追加する", async ({ demo }) => {
  expect(counts(demo)).toBe("2|1|1");
  expect(await status(demo)).toMatchObject({ level: "text", source: "attachments" });
});
Then(
  "手動取得は中断して位置と件数を保ち、同じ依頼の再送だけを受け付け、新規依頼と再開を拒否する",
  async ({ demo }) => {
    const id = demo.jobId;
    if (!id) throw Error("依頼がありません");
    // Continue from the previous commit, with one post remaining.
    const cursor = query(demo, "select before_id from backup_job_targets");
    expect(cursor).toMatch(/^\d+$/);
    positions.set(demo, cursor);
    expect(
      (
        await request(demo, "POST", "backup-jobs", {
          requestId: id,
          selection: [{ guildId: "1", nodeId: "102" }],
          limit: 1,
        })
      ).status,
    ).toBe(202);
    query(
      demo,
      `begin;update backup_jobs set message_limit=2;update backup_job_targets set state='queued',reason=null;commit`,
    );
    expect((await finishedJob(demo, id)).state).toBe("interrupted");
    expect(query(demo, "select before_id,scanned,added from backup_job_targets")).toBe(
      `${cursor}|1|1`,
    );
    expect((await request(demo, "POST", `backup-jobs/${id}/resume`)).status).toBe(503);
    expect(
      (
        await request(demo, "POST", "backup-jobs", {
          requestId: randomUUID(),
          selection: [{ guildId: "1", nodeId: "103" }],
          limit: 1,
        })
      ).status,
    ).toBe(503);
    expect(query(demo, "select count(*) from backup_jobs")).toBe("1");
  },
);
When("索引の使用率が95%になり、新着が届く", async ({ demo }) => {
  const saved = snapshot(demo);
  const previous = await read<{ to: string }[]>(demo, "capture-gaps");
  beforeStop.set(demo, new Set(previous.map((g) => g.to)));
  await incoming(demo, [80, 90, 95], false);
  expect(snapshot(demo)).toBe(saved);
});
Then("索引のため取得が停止し、保存済みの本文と添付は変わらない", async ({ demo }) => {
  expect(counts(demo)).toBe("2|1|1");
  expect(await status(demo)).toMatchObject({ level: "stop", source: "search" });
});
When("全保存先の空きが戻り、新着が届く", async ({ demo }) => {
  await incoming(demo, [20, 20, 20]);
});
Then(
  "新着の添付も保存し、停止区間を示し、中断した手動取得は明示的に再開すると残りを取得する",
  async ({ demo }) => {
    expect(await status(demo)).toMatchObject({ level: "normal" });
    expect(counts(demo)).toBe("3|2|1");
    const id = demo.jobId;
    if (!id) throw Error("依頼がありません");
    await fetchHistory(demo, "103", 1);
    await expect
      .poll(
        async () =>
          (await read<{ to: string }[]>(demo, "capture-gaps")).filter(
            (g) => !beforeStop.get(demo)?.has(g.to),
          ),
        { timeout: 30000 },
      )
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            places: expect.arrayContaining([{ guildId: "1", channelId: "101" }]),
          }),
        ]),
      );
    expect((await readJob(demo, id)).state).toBe("interrupted");
    expect(
      query(demo, `select before_id,scanned,added from backup_job_targets where job_id='${id}'`),
    ).toBe(`${positions.get(demo)}|1|1`);
    expect((await request(demo, "POST", `backup-jobs/${id}/resume`)).status).toBe(202);
    const job = await finishedJob(demo, id);
    expect(job.state).toBe("completed");
    expect(job.targets[0]).toMatchObject({ scanned: 2, added: 2 });
  },
);
// DNS can briefly lose the recreated API during fixture reset. Only repeat the
// idempotent setup with the original key, never the worker or its assertions.
async function queue(demo: Demo, nodeId: string, limit: number) {
  const body = { requestId: randomUUID(), selection: [{ guildId: "1", nodeId }], limit };
  let status = 0;
  await expect
    .poll(
      async () => {
        const response = await request(demo, "POST", "backup-jobs", body);
        status = response.status;
        await response.body?.cancel();
        return status;
      },
      { timeout: 30000 },
    )
    .not.toBe(502);
  expect(status).toBe(202);
}
When("「雑談」の2ページ目の取得中に容量制限が始まる", async ({ demo }) => {
  demo.env.compose("stop", "bot");
  await queue(demo, "101", 200);
  demo.env.compose(
    "exec",
    "-T",
    "-e",
    "APP_ENV=verify",
    "api",
    "node",
    "tools/interrupt.integration.ts",
    "101",
    "capacity",
    "1",
  );
});
Then("1ページ目の100件だけが確定し依頼は中断している", ({ demo }) => {
  expect(query(demo, "select state,scanned,added from backup_job_targets")).toBe(
    "interrupted|100|100",
  );
  expect(query(demo, "select count(*) from messages")).toBe("100");
});
Then("制限中は次の依頼のスレッド探索もページ取得も始めない", async ({ demo }) => {
  await queue(demo, "102", 1);
  demo.env.compose(
    "exec",
    "-T",
    "-e",
    "APP_ENV=verify",
    "api",
    "node",
    "tools/interrupt.integration.ts",
    "102",
    "capacity",
    "0",
  );
  expect(query(demo, "select state from backup_job_targets where channel_id='102'")).toBe(
    "interrupted",
  );
});
