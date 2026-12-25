import { type BrowserContext, expect, type Page } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { button } from "./interaction.ts";

async function writer(page: Page, context: BrowserContext) {
  await page
    .getByRole("navigation", { name: "チャンネル" })
    .getByRole("button", { name: "議事録", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "議事録" }).first()).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  const other = await context.newPage();
  await other.goto(page.url());
  const toggle = other.getByRole("switch", { name: "新着を保存" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  let sent = 0;
  return async (count: number) => {
    for (let i = 0; i < count; i++) {
      await button(other, "模擬投稿を送る").click();
      await expect(other.getByRole("article")).toHaveCount(++sent);
    }
  };
}

When(
  "「議事録」を開いたまま、別の画面から新着保存を有効にして模擬投稿を送る",
  async ({ page, context }) => {
    await (await writer(page, context))(1);
  },
);
Then("開いたままの画面に投稿とリアクションの件数が現れる", async ({ page }) => {
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(
    page.getByRole("article").getByRole("button", { name: "👍 1件の詳細" }),
  ).toBeVisible();
});

let send: (count: number) => Promise<void>;
When(
  "投稿が画面に収まらない会話の末尾を開いたまま、別の画面から投稿を足す",
  async ({ page, context }) => {
    await page.setViewportSize({ width: 1024, height: 460 });
    send = await writer(page, context);
    await send(5);
    await expect(page.getByRole("article")).toHaveCount(5);
    await send(1);
  },
);
Then("開いたままの画面は最後の投稿まで進む", async ({ page }) => {
  await expect(page.getByRole("article")).toHaveCount(6);
  await expect(page.getByRole("article").last()).toBeInViewport({ ratio: 0.9 });
});
Then("先頭まで戻って読んでいる間の新着では位置が変わらない", async ({ page }) => {
  const list = page.getByRole("region", { name: "メッセージ一覧" });
  await list.evaluate((node) => {
    node.scrollTop = 0;
  });
  await send(1);
  await expect(page.getByRole("article")).toHaveCount(7);
  expect(await list.evaluate((node) => node.scrollTop)).toBe(0);
});
