import { expect } from "@playwright/test";
import { Then, When } from "../server-fixtures.ts";

When("クライアントが起動確認用のURLを取得する", async ({ request, exchange, healthUrl }) => {
  exchange.response = await request.get(healthUrl);
});
Then("APIから正常な起動を示す応答が返る", async ({ exchange }) => {
  expect(exchange.response?.status()).toBe(200);
  expect(await exchange.response?.json()).toEqual({ ok: true });
});
When("ブラウザーで起動確認用のURLを開く", async ({ page, healthUrl }) => {
  await page.goto(healthUrl);
});
Then("起動確認の結果を画面で読める", async ({ page }) => {
  await expect(page.locator("body")).toContainText(/"ok"\s*:\s*true/);
});
