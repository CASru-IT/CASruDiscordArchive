import { expect } from "@playwright/test";
import { inBot } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

When("保存済み投稿の位置を読んだ直後にその投稿を消去する", async ({ demo }) => {
  inBot(demo, "node", "tools/timeline-race.integration.ts");
});
Then("会話APIは見つからないと返し保存先から投稿が消えている", async ({ demo }) => {
  expect(inBot(demo, "node", "tools/timeline-race.integration.ts", "check")).toBe("ok");
});
