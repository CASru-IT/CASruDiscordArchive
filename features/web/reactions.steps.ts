import { expect } from "@playwright/test";
import { Then } from "../fixtures.ts";
import { button, modal as dialog } from "./interaction.ts";

Then("投稿の下に絵文字と件数が出て、押すと付けた人と付け外しの記録を読める", async ({ page }) => {
  const chip = page.getByRole("article").getByRole("button", { name: "👍 1件の詳細" });
  await expect(chip).toContainText("1");
  await chip.click();
  const record = dialog(page).getByRole("region", { name: "リアクション" });
  await expect(record).toContainText("小林 葵");
  await expect(record.getByRole("listitem").filter({ hasText: "三浦 透が外した" })).toHaveCount(1);
  // The record follows the versions instead of covering them.
  const versions = await dialog(page).getByRole("list").first().boundingBox();
  const below = await record.boundingBox();
  expect(below?.y).toBeGreaterThanOrEqual((versions?.y ?? 0) + (versions?.height ?? 0));
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(chip).toBeFocused();
  // The history button still opens the same record.
  await button(page, "履歴と添付").click();
  await expect(dialog(page).getByRole("region", { name: "リアクション" })).toBeVisible();
});

Then("件数だけが分かるリアクションも、履歴を開くと欄があり人は未取得と分かる", async ({ page }) => {
  // What an interrupted capture leaves: a count, no people and no record.
  const emoji = { id: null, name: "👍", animated: false, image: false };
  await page.route("**/reactions", (route) =>
    route.fulfill({ json: { reactions: [{ emoji, count: 3, users: [] }], history: [] } }),
  );
  await button(page, "履歴と添付").click();
  const record = dialog(page).getByRole("region", { name: "リアクション" });
  await expect(record).toContainText("付けた人は未取得");
});
