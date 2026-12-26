import { expect } from "@playwright/test";
import { inBot } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

When("順番を付けて検出した後、順番を入れ替えて検出する", async ({ demo, archive }) => {
  archive.results.push(inBot(demo, "node", "tools/order.integration.ts").trim());
});
Then("保存した一覧が検出のたびにその順で並ぶ", async ({ archive }) => {
  expect(archive.results.join().split("\n")).toContain("ok");
});
Then("順番が同じならIDの桁数が違っても作成順に並ぶ", async ({ archive }) => {
  expect(archive.results.join().split("\n")).toContain("created");
});
