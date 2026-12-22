import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { button, expectReducedMotion, holdResponse, watchText } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

const title = "main header";
const panel = '[aria-label="保存設定"]';
const send = (page: Page) => button(page, "模擬投稿を送る");

When("「議事録」「運営相談」「デザイン」を続けて選ぶ", async ({ page }) => {
  await choose(page, "議事録");
  await expect(page.locator(title).getByRole("heading")).toHaveText("議事録");
  const labels = ["議事録", "運営相談", "デザイン"];
  const heading = await watchText(page, title, labels);
  const selected = await watchText(page, panel, labels);
  await choose(page, "運営相談");
  await choose(page, "デザイン");
  await expect(page.locator(title).getByRole("heading")).toHaveText("デザイン");
  await expect(settings(page).getByText("デザイン", { exact: true })).toBeVisible();
  await heading();
  await selected();
});
Then("見出しと保存設定を見失わず、最後の選択だけを操作できる", async ({ page }) => {
  await expect(
    page.getByRole("main").getByRole("heading", { name: /議事録|運営相談/ }),
  ).toHaveCount(0);
  await expect(settings(page).getByRole("group", { name: "保存ルール" })).toHaveCount(1);
  await choose(page, "運営相談");
  await expect(page.locator(title).getByRole("heading")).toHaveText("運営相談");
  await expect(send(page)).toBeEnabled();
});
When("新着の保存を有効にする", async ({ page }) => {
  const status = await watchText(page, panel, ["保存停止中", "保存対象"]);
  await page.getByRole("switch", { name: "新着を保存" }).click();
  await expect(settings(page).getByText("保存対象", { exact: true })).toBeVisible();
  await expect(settings(page).getByText("保存停止中", { exact: true })).toHaveCount(0);
  await status();
});
Then("保存状態も文字が消える瞬間を挟まず切り替わる", async ({ page }) => {
  await expect(page.getByRole("switch", { name: "新着を保存" })).toBeChecked();
  await expect(page.getByRole("main").getByText("保存対象", { exact: true })).toBeVisible();
});
Then("送信結果を待たずに別のチャンネルを選んでも最新の表示だけが残る", async ({ page }) => {
  const held = await holdResponse(page, "**/simulate");
  await send(page).click();
  await held.ready;
  await choose(page, "議事録");
  await choose(page, "お知らせ");
  await choose(page, "議事録");
  await held.release();
  await expect(page.locator(title).getByRole("heading")).toHaveText("議事録");
  await expect(send(page)).toBeEnabled();
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.locator(".toast[role=status]")).toBeEmpty();
});
Then("動きを減らす設定では以前の文字もアニメーションも残らない", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await choose(page, "運営相談");
  await expect(page.locator(title).getByRole("heading")).toHaveText("運営相談");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expectReducedMotion(page.getByRole("main"));
});

When("「運営」の設定変更後にサーバー一覧の応答を保留したままログアウトする", async ({ page }) => {
  await choose(page, "運営");
  const held = await holdResponse(page, "**/api/guilds");
  await page.getByRole("switch", { name: "新着を保存" }).click();
  await held.ready;
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page.getByRole("button", { name: "ログイン" })).toBeVisible();
  await held.release();
});
Then("以前のサーバー一覧が届いてもログイン画面が維持される", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "サーバー" })).toHaveCount(0);
});

When("ログアウト応答を保留して再ログインを試みる", async ({ page, demo }) => {
  const held = await holdResponse(page, "**/api/session");
  await page.getByRole("button", { name: "ログアウト" }).click();
  await held.ready;
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "サーバー" })).toHaveCount(0);
  await page.getByLabel("パスワード").fill(readFileSync(demo.env.adminSecret, "utf8").trim());
  await expect(page.getByRole("button", { name: "ログイン" })).toBeDisabled({ timeout: 2000 });
  await held.release();
  await page.getByRole("button", { name: "ログイン" }).click();
});
Then("応答後のログインは維持される", async ({ page }) => {
  await expect(page.getByRole("navigation", { name: "サーバー" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("navigation", { name: "サーバー" })).toBeVisible();
});

When("ログアウトが失敗する", async ({ page }) => {
  let failed = false;
  await page.route("**/api/session", async (route) => {
    if (route.request().method() === "DELETE" && !failed) {
      failed = true;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "failed" }),
      });
    } else await route.continue();
  });
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
});
Then("セッションが残る可能性を知らせ再試行後はログイン画面が維持される", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await expect(
    page.getByText(
      "ログアウトに失敗しました。セッションが有効な可能性があります。再試行してください。",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "ログアウトを再試行" }).click();
  await expect(
    page.getByText(
      "ログアウトに失敗しました。セッションが有効な可能性があります。再試行してください。",
    ),
  ).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
});
