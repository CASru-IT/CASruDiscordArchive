import { expect } from "@playwright/test";
import { inBot } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

When("添付のある投稿を保存し、添付を外して編集する", async ({ demo, archive }) => {
  archive.results.push(inBot(demo, "node", "tools/timeline-files.integration.ts").trim());
});
Then("一覧の添付は現在の版の内容になる", async ({ archive }) => {
  expect(archive.results).toEqual(["ok"]);
});
