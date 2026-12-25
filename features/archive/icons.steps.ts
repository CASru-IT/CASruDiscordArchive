import { expect } from "@playwright/test";
import { inBot } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

const script = "tools/icons.integration.ts";
When("画像のない投稿を保存した後、画像付きで取り直す", async ({ demo, archive }) => {
  archive.results.push(inBot(demo, "node", script, "avatar").trim());
});
Then("投稿者の画像が補われ、版は増えない", async ({ archive }) => {
  expect(archive.results).toEqual(["ok"]);
});
When("サーバーの画像を付け、差し替え、削除して検出する", async ({ demo, archive }) => {
  archive.results.push(inBot(demo, "node", script, "server").trim());
});
Then("保存されたサーバーの画像が検出のたびに追従する", async ({ archive }) => {
  expect(archive.results).toEqual(["ok"]);
});
