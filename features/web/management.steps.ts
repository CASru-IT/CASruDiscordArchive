import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import {
  button,
  modal as dialog,
  expectReducedMotion,
  holdResponse,
  releaseBeforeDialogUpdate,
} from "./interaction.ts";
import { choose } from "./settings.steps.ts";

const article = (page: Page) => page.getByRole("article");
async function expectRemoved(page: Page) {
  await expect(dialog(page)).toHaveCount(0);
  await expect(article(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "メッセージ一覧" })).toBeFocused();
}
async function submit(page: Page, name: string) {
  await choose(page, name);
  const toggle = page.getByRole("switch", { name: "新着を保存" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await button(page, "模擬投稿を送る").click();
  await expect(article(page)).toHaveCount(1);
}
When(
  "「{word}」の新着保存を有効にして編集のある模擬投稿を送る",
  async ({ page, demo }, name: string) => {
    await submit(page, name);
    demo.messageId = await article(page).getAttribute("data-message-id");
    expect(demo.messageId).toMatch(/^\d+$/);
  },
);
async function checkFile(page: Page) {
  await button(page, "履歴と添付").click();
  const panel = dialog(page);
  const current = panel.getByRole("listitem").filter({ hasText: "現在の版" });
  const prior = panel.getByRole("listitem").filter({ hasText: "以前の版" });
  const body = await page.locator("article p").innerText();
  await expect(current).toContainText(body);
  await expect(current.getByRole("link")).toHaveCount(0);
  await expect(prior).toContainText("打ち合わせ用のメモを共有します。");
  const download = page.waitForEvent("download");
  await prior.getByRole("link", { name: /メモ.txt/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("メモ.txt");
  expect(readFileSync(await file.path(), "utf8")).toContain("展示会の準備");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(button(page, "履歴と添付")).toBeFocused();
}
Then("Discordで削除済みの投稿の現在と編集前の版を見分けて添付を開ける", async ({ page }) => {
  await expect(article(page)).toContainText("Discordで削除済み");
  await checkFile(page);
});
When("添付の上限を1024バイトにしてtxtを除外し再読み込みする", async ({ page }) => {
  await button(page, "添付の保存設定").click();
  const form = dialog(page);
  await form.getByLabel("サイズ上限（バイト）").fill("1024");
  await form.getByLabel("除外する拡張子").fill("TXT");
  await button(page, "設定を保存").click();
  await expect(form).toHaveCount(0);
  await page.reload();
  await button(page, "添付の保存設定").click();
  await expect(form.getByLabel("サイズ上限（バイト）")).toHaveValue("1024");
  await expect(form.getByLabel("除外する拡張子")).toHaveValue("txt");
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
});
Then(
  "保存済み添付を開けて、別のサーバーで新たに保存した投稿の添付は除外される",
  async ({ page }) => {
    await checkFile(page);
    await button(page, "学祭準備室").click();
    await submit(page, "議事録");
    await button(page, "履歴と添付").click();
    await expect(dialog(page)).toContainText("拡張子で除外");
    await expect(dialog(page).getByRole("link")).toHaveCount(0);
  },
);
async function selectMode(page: Page, mode: string) {
  const launch = button(page, "投稿を削除");
  await expect(launch).toBeVisible();
  await launch.click();
  await expect(dialog(page)).toContainText("再取得");
  await dialog(page).getByText(mode, { exact: true }).click();
  await expect(dialog(page).getByRole("radio", { name: new RegExp(mode) })).toBeChecked();
}
When("「{word}」を選んでから削除を取り消す", async ({ page }, mode: string) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const changes: string[] = [];
  page.on("request", (request) => {
    if (["POST", "DELETE"].includes(request.method())) changes.push(request.method());
  });
  await selectMode(page, mode);
  await expectReducedMotion(dialog(page));
  await button(page, "キャンセル").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(changes).toEqual([]);
});
Then("投稿が残り削除ボタンにフォーカスが戻る", async ({ page }) => {
  await expect(article(page)).toHaveCount(1);
  await expect(button(page, "投稿を削除")).toBeFocused();
});
When("「{word}」で削除を確定する", async ({ page }, mode: string) => {
  await selectMode(page, mode);
  await dialog(page)
    .getByRole("button", {
      name: mode === "通常削除" ? "削除する" : "削除して再取得を禁止する",
      exact: true,
    })
    .click();
});
Then(
  "表示と履歴から消え、再取得禁止の記録は{int}件になる",
  async ({ page, demo }, count: number) => {
    await expectRemoved(page);
    const response = await page.request.get(
      `${demo.url}/api/guilds/1/channels/111/messages/${demo.messageId}`,
    );
    expect(response.status()).toBe(404);
    const result = demo.env.compose(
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
      "select count(*) from blocked_messages",
    );
    expect(result).toBe(String(count));
    await page.reload();
    await expect(button(page, "模擬投稿を送る")).toBeEnabled();
    await expect(article(page)).toHaveCount(0);
  },
);
When("動きを減らす設定で「削除して再取得禁止」を選ぶ", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await selectMode(page, "削除して再取得禁止");
  await expectReducedMotion(dialog(page));
});
When("一覧の更新より先に描画の機会が来る状態で削除を確定する", async ({ page }) => {
  const held = await holdResponse(page, "**/messages/*/erasure");
  await button(page, "削除して再取得を禁止する").click();
  await held.ready;
  await releaseBeforeDialogUpdate(page, held);
});
Then("削除を反映したあとにメッセージ一覧にフォーカスが戻る", async ({ page }) => {
  await expectRemoved(page);
});
Then("その後の新着で一覧が更新されても移動先のフォーカスを保つ", async ({ page }) => {
  const held = await holdResponse(page, "**/channels/111/messages");
  const target = button(page, "保存設定を切り替える");
  await button(page, "模擬投稿を送る").click();
  await held.ready;
  try {
    await target.focus();
  } finally {
    await held.release();
  }
  await expect(article(page)).toHaveCount(1);
  // Include focus changes scheduled for the first paint of the updated conversation.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await expect(target).toBeFocused();
});

When("その投稿への返信も表示してから別の管理者が元の投稿を削除する", async ({ page, demo }) => {
  const id = demo.messageId;
  if (!id || !/^\d+$/.test(id)) throw Error("検証用の投稿IDが必要です");
  await button(page, "模擬投稿を送る").click();
  await expect(article(page)).toHaveCount(2);
  demo.env.compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-U",
    "archive",
    "-d",
    "archive",
    "-c",
    `UPDATE messages SET reference=jsonb_build_object('kind','reply','id','${id}') WHERE id <> '${id}'`,
  );
  await page.reload();
  await expect(button(page, "返信元を表示")).toBeVisible();
  const response = await page.request.delete(
    `${demo.url}/api/guilds/1/channels/111/messages/${id}`,
    { headers: { "x-casru": "1" } },
  );
  expect(response.status()).toBe(200);
});
When("残っている画面で「{word}」を試みる", async ({ page, demo }, action: string) => {
  const row = page.locator(`article[data-message-id="${demo.messageId}"]`);
  if (action === "返信元の閲覧") await button(page, "返信元を表示").click();
  else if (action === "通常削除") {
    await row.getByRole("button", { name: "投稿を削除" }).click();
    await button(page, "削除する").click();
  } else await row.getByRole("button", { name: "履歴と添付" }).click();
});
Then("元の投稿は見つからないと表示し、返信の本文だけを残す", async ({ page, demo }) => {
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("status")).toHaveText("対象の記録が見つかりません。");
  await expect(page.locator(`article[data-message-id="${demo.messageId}"]`)).toHaveCount(0);
  await expect(article(page)).toHaveCount(1);
  await expect(article(page).locator("p")).not.toBeEmpty();
  await expect(button(page, "返信元は参照できません")).toBeDisabled();
});
