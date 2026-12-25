import { expect } from "@playwright/test";
import { Given, Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

const url = "/api/backup-jobs";
const id = "bcc032fa-3771-432d-8d4f-37b146a60ecb";
Given("2件指定の依頼が1件追加した後に中断している", async ({ backfill }) => {
  backfill.requests.push({
    id,
    requestedAt: "2026-01-01T12:00:00.000Z",
    limit: 2,
    state: "interrupted",
    targets: [
      {
        guildId: "1",
        channelId: "111",
        state: "interrupted",
        scanned: 2,
        periodPercent: 50,
        added: 1,
        reason: "interrupted",
      },
    ],
  });
});
When("管理者が進捗を取得して中断した依頼を再開する", async ({ backfill }) => {
  let resumed = false;
  const app = await asAdministrator({
    listJobs: async () => backfill.requests,
    resumeJob: async (key: string) => {
      if (key !== id) return "missing";
      if (resumed) return "conflict";
      resumed = true;
      return { id };
    },
  });
  try {
    const jobs = await app.inject({ ...adminRequest, method: "GET", url });
    expect(jobs.statusCode).toBe(200);
    expect(jobs.json()).toEqual(backfill.requests);
    const post = (job: string) =>
      app.inject({ ...adminRequest, method: "POST", url: url + "/" + job + "/resume" });
    const response = await post(id);
    backfill.status = response.statusCode;
    expect(response.json()).toEqual({ id });
    backfill.requests.push(
      (await post(id)).statusCode,
      (await post("00000000-0000-4000-8000-000000000001")).statusCode,
    );
  } finally {
    await app.close();
  }
});
Then("追加済み1件を表示し同じ依頼の再開を受け付ける", async ({ backfill }) => {
  expect(backfill.requests[0]).toMatchObject({ id, targets: [{ added: 1 }] });
  expect(backfill.status).toBe(202);
});
Then("続けて同じ依頼を再開すると競合し未知の依頼の再開は見つからない", async ({ backfill }) => {
  expect(backfill.requests.slice(1)).toEqual([409, 404]);
});
