import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { Given, Then, When } from "../fixtures.ts";
import { open, recordNotices } from "./interaction.ts";

const toggle = (page: Page) => page.getByRole("switch", { name: "新着を保存" });
export const choose = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "チャンネル" })
    .getByRole("button", { name, exact: true })
    .click();
export const settings = (page: Page) =>
  page
    .getByRole("complementary", { name: "インスペクタ" })
    .locator(
      ".tab-page:not([inert]) .management-pane:not([inert]), .management-pane.export:not([inert])",
    );
Given("管理者が幅1024pxの画面からログインする", async ({ page, demo }) => {
  await recordNotices(page);
  await open(page, () => page.goto(demo.url));
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await page.getByLabel("パスワード").fill(readFileSync(demo.env.adminSecret, "utf8").trim());
  await page.getByRole("button", { name: "ログイン" }).click();
  expect(page.viewportSize()?.width).toBe(1024);
  await expect(settings(page)).toBeInViewport();
  await expect(toggle(page)).toBeInViewport();
  await expect(page.getByRole("button", { name: "共通設定" })).toBeInViewport();
});
Given("4つのサーバーがあり新着保存はまだ無効である", async ({ page }) => {
  await expect(
    page
      .getByRole("navigation", { name: "サーバー" })
      .getByRole("button")
      .and(page.locator("[aria-current]")),
  ).toHaveCount(4);
  await expect(toggle(page)).not.toBeChecked();
});
When("「運営」を除外して「議事録」だけを例外にする", async ({ page }) => {
  for (const [name, label] of [
    ["運営", "除外する"],
    ["議事録", "例外として保存"],
  ] as const) {
    await choose(page, name);
    await settings(page).getByText(label, { exact: true }).click();
    await expect(settings(page).getByRole("radio", { name: new RegExp(label) })).toBeChecked();
  }
});
When("新着保存を有効にして動きを減らした画面で再読み込みする", async ({ page }) => {
  await toggle(page).click();
  await expect(toggle(page)).toBeChecked();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(toggle(page)).toBeChecked();
});
Then("「議事録」とそのスレッドが保存対象になり「運営相談」は除外される", async ({ page }) => {
  for (const [name, result] of [
    ["議事録", "保存対象"],
    ["春の展示会", "保存対象"],
    ["運営相談", "保存対象外"],
  ] as const) {
    await choose(page, name);
    await expect(settings(page).getByText(result, { exact: true })).toBeVisible();
  }
});
Then("別のサーバーの保存設定は変わらない", async ({ page }) => {
  await page.getByRole("button", { name: "学祭準備室" }).click();
  await expect(toggle(page)).not.toBeChecked();
  await choose(page, "議事録");
  await expect(settings(page).getByRole("radio", { name: /上位に従う/ })).toBeChecked();
});

When("共通設定で周知のひな形を開く", async ({ page }) => {
  await page.getByRole("button", { name: "共通設定" }).click();
  await page.getByRole("button", { name: "周知のひな形" }).click();
});
Then("告知文をコピーでき、コピーが拒否されたポリシーは手動で選択できる", async ({ page }) => {
  await page.evaluate(() => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          if (copied) throw new Error("denied");
          copied = value;
        },
        readText: async () => copied,
      },
    });
  });
  await page.getByRole("button", { name: "告知文をコピー" }).click();
  const notice = await page.getByRole("textbox", { name: "告知文" }).inputValue();
  expect(notice).toContain("削除");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(notice);
  await page.getByRole("button", { name: "プライバシーポリシーをコピー" }).click();
  const policy = page.getByRole("textbox", { name: "プライバシーポリシー" });
  await policy.selectText();
  expect(await policy.inputValue()).toContain("問い合わせ");
});

Given("検出済みのサーバーがない状態で開き直す", async ({ page }) => {
  await page.route("**/api/guilds", (route) => route.fulfill({ json: [] }));
  await page.reload();
  await expect(page.getByText("検出済みのサーバーがありません")).toBeVisible();
});
