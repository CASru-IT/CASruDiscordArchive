import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { button } from "./interaction.ts";

When(
  "「議事録」を開いたまま、別の画面から新着保存を有効にして模擬投稿を送る",
  async ({ page, context }) => {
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
    await button(other, "模擬投稿を送る").click();
    await expect(other.getByRole("article")).toHaveCount(1);
  },
);
Then("開いたままの画面に投稿とリアクションの件数が現れる", async ({ page }) => {
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(
    page.getByRole("article").getByRole("button", { name: "👍 1件の詳細" }),
  ).toBeVisible();
});
