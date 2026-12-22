import { expect, type Page } from "@playwright/test";
import { Then, test, When } from "../fixtures.ts";
import { expectNotice, open } from "./interaction.ts";
import { choose } from "./settings.steps.ts";

async function send(page: Page, name: string, saved: boolean) {
  await choose(page, name);
  const button = page.getByRole("button", { name: "模擬投稿を送る" });
  await expect(button).toBeVisible();
  await expectNotice(
    page,
    saved ? "新着を1件保存しました" : "保存対象外のため記録しませんでした",
    () => button.click(),
  );
  await expect(page.getByRole("article")).toHaveCount(saved ? 1 : 0);
}
When("有効化前の「議事録」に模擬投稿を送る", async ({ page }) => send(page, "議事録", false));
When("「運営相談」と「議事録」に模擬投稿を1件ずつ送る", async ({ page }) => {
  await send(page, "運営相談", false);
  await send(page, "議事録", true);
});
Then("保存されたのは「議事録」の新着1件だけである", async ({ page, demo }) => {
  demo.messageId = await page.getByRole("article").getAttribute("data-message-id");
  expect(demo.messageId).toMatch(/^\d+$/);
  expect(
    demo.env.compose(
      "exec",
      "-T",
      "db",
      "psql",
      "-U",
      "archive",
      "-d",
      "archive",
      "-At",
      "-c",
      "select id from messages",
    ),
  ).toBe(demo.messageId);
});
When("BotとAPIを再起動する", async ({ demo }) => {
  demo.env.compose("restart", "--timeout", "3", "bot", "api");
  demo.env.compose(
    "up",
    "--no-deps",
    "--no-build",
    "--wait",
    "--wait-timeout",
    "210",
    "bot",
    "api",
  );
});
Then("履歴を取得せず同じ投稿が1件だけ表示される", async ({ demo, page }) => {
  // Restarting both services may change the API address cached by the Web proxy.
  await expect.poll(async () => (await page.request.get(`${demo.url}/api/health`)).ok()).toBe(true);
  await open(page, () => page.reload());
  const article = page.getByRole("article");
  await expect(article).toHaveCount(1);
  await expect(article).toHaveAttribute("data-message-id", demo.messageId ?? "");
  await expect(article.locator("p")).not.toBeEmpty();
  const logs = demo.env.compose("logs", "--no-color", "bot");
  expect(logs.match(/history-probe-ready/g)).toHaveLength(2);
  expect(logs).not.toContain("history-request");
  await page.screenshot({ path: test.info().outputPath("archive.png") });
});
Then("ログアウトすると投稿は表示されない", async ({ page }) => {
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
});
