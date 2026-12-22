/// <reference lib="dom" />
import { expect, type Page } from "@playwright/test";
import { Given, Then, When } from "../fixtures.ts";
import {
  aim,
  button,
  expectNotice,
  expectReducedMotion,
  holdResponse,
  modal,
  watchText,
} from "./interaction.ts";

const outside = (page: Page) => page.mouse.click(20, 100);
const history = (page: Page) => button(page, "履歴と添付");

Then(
  "履歴と削除と添付設定は内側からのドラッグでは閉じず、外側のクリックで取り消せる",
  async ({ page }) => {
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() !== "GET") writes.push(r.method());
    });
    for (const name of ["履歴と添付", "投稿を削除", "添付の保存設定"]) {
      const trigger = button(page, name);
      await trigger.click();
      const title = modal(page).getByRole("heading");
      await expect(title).toBeVisible();
      await title.hover();
      await page.mouse.down();
      await page.mouse.move(20, 100, { steps: 4 });
      await page.mouse.up();
      await expect(modal(page)).toBeVisible();
      await outside(page);
      await expect(modal(page)).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(writes).toEqual([]);
    await expect(page.getByRole("article")).toHaveCount(1);
  },
);
Then("応答の遅い履歴を閉じてすぐ開き直しても操作できる", async ({ page, demo }) => {
  const held = await holdResponse(page, `**/messages/${demo.messageId}`);
  const reopen = await aim(history(page));
  await reopen();
  await held.ready;
  await page.keyboard.press("Escape");
  await reopen();
  await expect(modal(page).getByRole("link")).toBeVisible();
  await held.release();
  await expect(modal(page)).toHaveCount(1);
  await button(page, "閉じる").click();
  await expect(history(page)).toBeFocused();
});
When("添付設定を開く", async ({ page }) => {
  await button(page, "添付の保存設定").click();
  await expect(modal(page).getByLabel("サイズ上限（バイト）")).toBeEditable();
});
Then("サイズ上限の誤りは入力中に分かり、正しく直すまで送信されない", async ({ page }) => {
  const field = modal(page).getByLabel("サイズ上限（バイト）");
  const save = button(page, "設定を保存");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT") writes.push(r.url());
  });
  await field.focus();
  for (const text of ["-1", "1.5", "9007199254740992"]) {
    await field.fill(text);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(/整数|上限/);
    await expect(field).toBeFocused();
    await expect(save).toBeDisabled();
    await field.press("Enter");
  }
  for (const text of ["", "0", "1024"]) {
    await field.fill(text);
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeEnabled();
  }
  expect(writes).toHaveLength(0);
  await expect(field).toBeFocused();
});
Then("保存中は外を押しても閉じず、完了の通知は自動で消える", async ({ page }) => {
  const held = await holdResponse(page, "**/attachment-policy");
  await button(page, "設定を保存").click();
  await held.ready;
  await outside(page);
  await expect(modal(page)).toBeVisible();
  await expect(button(page, "設定を保存")).toBeDisabled();
  await expectNotice(page, "添付の保存設定を更新しました", held.release);
  await expect(modal(page)).toHaveCount(0);
  await expect(page.getByText("添付の保存設定を更新しました")).toBeHidden();
});
Given("通知が自動で消えないよう、画面の時計を止めておく", async ({ page }) => {
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 60_000);
});
Then("一時的な保存結果はトーストに出て投稿の操作を遮らない", async ({ page }) => {
  const toast = page.getByText("新着を1件保存しました");
  const open = await aim(history(page));
  await expect(toast).toBeVisible();
  await open();
  await expect(modal(page).getByRole("link")).toBeVisible();
  await expect(toast).toBeVisible();
  await page.keyboard.press("Escape");
  await page.clock.resume();
});
Then("Discordで削除済みと分かり、投稿の操作は使える", async ({ page }) => {
  await expect(page.getByRole("article").getByText("Discordで削除済み")).toBeVisible();
  await expect(button(page, "投稿を削除")).toBeEnabled();
  await history(page).click();
  await expect(modal(page).getByRole("link")).toBeVisible();
});
Then("一覧の応答待ちに消えた投稿の履歴を開くと、新着だけが残る", async ({ page, demo }) => {
  const held = await holdResponse(page, "**/channels/111/messages");
  await button(page, "模擬投稿を送る").click();
  await held.ready;
  const endpoint = `${demo.url}/api/guilds/1/channels/111/messages/${demo.messageId}`;
  try {
    await expect(history(page)).toBeEnabled();
    expect((await page.request.delete(endpoint, { headers: { "x-casru": "1" } })).status()).toBe(
      200,
    );
    await history(page).click();
    await expect(page.getByRole("article")).toHaveCount(0);
  } finally {
    await held.release();
  }
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).not.toHaveAttribute(
    "data-message-id",
    demo.messageId ?? "",
  );
  await history(page).click();
  await expect(modal(page).getByRole("link")).toBeVisible();
});

When("添付設定を開いてから取り消す", async ({ page }) => {
  await button(page, "添付の保存設定").click();
  await button(page, "キャンセル").click();
});
Then("取り消した直後に同じ設定を開き直せる", async ({ page }) => {
  const trigger = button(page, "添付の保存設定");
  await expect(trigger).toBeFocused();
  const reopen = await aim(trigger);
  await reopen();
  await expect(modal(page).getByLabel("サイズ上限（バイト）")).toBeEditable();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
Then("動きを減らす設定で添付設定をすぐに開き直せる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const trigger = button(page, "添付の保存設定");
  for (let i = 0; i < 2; i++) {
    await trigger.click();
    await expect(modal(page).getByLabel("サイズ上限（バイト）")).toBeEditable();
    await expectReducedMotion(modal(page));
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});
When("添付設定の応答を保留して読み込み中の案内を表示する", async ({ page }) => {
  const held = await holdResponse(page, "**/attachment-policy");
  await button(page, "添付の保存設定").click();
  await held.ready;
  const loading = "設定を読み込んでいます…";
  const result = "ファイルの消去待ち　0 件";
  await expect(modal(page).getByText(loading)).toBeVisible();
  const continuous = await watchText(page, "dialog", [loading, result]);
  const cancel = await aim(button(page, "キャンセル"));
  await held.release();
  await expect(modal(page).getByText(result)).toBeVisible();
  await expect(modal(page).getByText(loading)).toHaveCount(0);
  await continuous();
  await cancel();
});
Then("案内から結果まで表示が途切れず、応答前に狙った位置で取り消せる", async ({ page }) => {
  await expect(modal(page)).toHaveCount(0);
  await expect(button(page, "添付の保存設定")).toBeFocused();
});
