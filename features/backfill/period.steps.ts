import { expect } from "@playwright/test";
import { fetchHistory, readJob } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

const percent = async (demo: Parameters<typeof readJob>[0]) => {
  const job = await readJob(demo, String(demo.jobId));
  return job.targets[0]?.periodPercent;
};
When("「雑談」を2件指定で手動取得する", async ({ demo }) => {
  demo.jobId = (await fetchHistory(demo, "101", 2)).id;
});
When("「議事録」を全期間で手動取得する", async ({ demo }) => {
  demo.jobId = (await fetchHistory(demo, "111", null)).id;
});
Then("取得履歴の割合は0より大きく100より小さいまま読み直せる", async ({ demo }) => {
  const first = await percent(demo);
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(100);
  expect(await percent(demo)).toBe(first);
});
Then("取得履歴の割合は100になる", async ({ demo }) => {
  expect(await percent(demo)).toBe(100);
});
