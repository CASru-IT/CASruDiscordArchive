import { expect, type Page } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { button, expectReducedMotion, modal } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

// UI acceptance boundary for #67.
// Real search execution depends on #84 (search API) and around-message timeline loading;
// do not hardcode undecided HTTP routes or wire schemas in this step file.
const savedScroll = new WeakMap<Page, number>();
const searchBar = (page: Page) => page.getByRole("combobox", { name: "投稿を検索" });
const candidateList = (page: Page) => page.getByRole("listbox", { name: "検索候補" });
const searchResults = (page: Page) => page.getByRole("region", { name: "検索結果" });
const backToResults = (page: Page) => button(page, "検索結果へ戻る");
const manualCheck = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: `${name}を取得`, exact: true });

When(
  "手動取得で対象を選び、検索バーで候補をキーボード操作して閉じられることを確かめる",
  async ({ page }) => {
    await button(page, "手動取得").click();
    await manualCheck(page, "議事録").check();
    await expect(manualCheck(page, "議事録")).toBeChecked();

    const input = searchBar(page);
    await expect(input).toBeVisible();
    await input.click();
    await input.fill("議事録");
    await expect(candidateList(page)).toBeVisible();
    await input.press("ArrowDown");
    await input.press("ArrowUp");
    await input.press("Enter");
    await input.fill("議事録");
    await expect(candidateList(page)).toBeVisible();
    await input.press("Escape");
    await expect(candidateList(page)).toHaveCount(0);
    await expect(input).toBeFocused();
  },
);

When("検索を実行して中央を結果一覧に切り替える", async ({ page }) => {
  const input = searchBar(page);
  await input.fill("議事録");
  await input.press("Enter");
  await expect(searchResults(page)).toBeVisible();
});

Then("幅1024pxで横スクロールせず、左の取得対象と右のパネル状態が保たれる", async ({ page }) => {
  expect(page.viewportSize()?.width).toBe(1024);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await expect(manualCheck(page, "議事録")).toBeChecked();
  await expect(settings(page)).toBeInViewport();
  await expect(button(page, "手動取得")).toHaveAttribute("aria-pressed", "true");
});

When("保存済みの投稿を検索して結果一覧の途中から該当投稿を開く", async ({ page }) => {
  await choose(page, "議事録");
  const toggle = page.getByRole("switch", { name: "新着を保存" });
  if (!(await toggle.isChecked())) {
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
  await button(page, "模擬投稿を送る").click();
  await expect(page.getByRole("article")).toHaveCount(1);

  const input = searchBar(page);
  await input.fill("メモ");
  await input.press("Enter");
  await expect(searchResults(page)).toBeVisible();
  const scrollTop = await searchResults(page).evaluate((el) => {
    el.scrollTop = Math.min(120, Math.max(0, el.scrollHeight - el.clientHeight));
    return el.scrollTop;
  });
  savedScroll.set(page, scrollTop);
  await searchResults(page).getByRole("button").first().click();
});

Then(
  "該当チャンネルの投稿が強調され、検索結果へ戻ると条件と一覧位置とフォーカスが復元される",
  async ({ page }) => {
    await expect(page.locator("article[data-highlighted='true']")).toHaveCount(1);
    await expect(backToResults(page)).toBeVisible();
    await backToResults(page).click();
    await expect(searchResults(page)).toBeVisible();
    await expect(searchBar(page)).toHaveValue("メモ");
    const expectedScroll = savedScroll.get(page) ?? 0;
    await expect
      .poll(() => searchResults(page).evaluate((el) => el.scrollTop))
      .toBe(expectedScroll);
    await expect(searchResults(page).getByRole("button").first()).toBeFocused();
  },
);

Then("動きを減らす設定で検索結果と会話を往復しても演出が残らず操作できる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await searchResults(page).getByRole("button").first().click();
  await expect(page.locator("article[data-highlighted='true']")).toHaveCount(1);
  await expectReducedMotion(page.getByRole("main"));
  await backToResults(page).click();
  await expect(searchResults(page)).toBeVisible();
  await expectReducedMotion(page.getByRole("main"));
});

When("検索結果から開いた投稿を削除確定して結果一覧へ戻る", async ({ page }) => {
  await choose(page, "議事録");
  const toggle = page.getByRole("switch", { name: "新着を保存" });
  if (!(await toggle.isChecked())) {
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
  await button(page, "模擬投稿を送る").click();
  await expect(page.getByRole("article")).toHaveCount(1);

  const input = searchBar(page);
  await input.fill("メモ");
  await input.press("Enter");
  await expect(searchResults(page)).toBeVisible();
  await searchResults(page).getByRole("button").first().click();
  await button(page, "投稿を削除").click();
  await modal(page).getByRole("button", { name: "削除する", exact: true }).click();
  await expect(modal(page)).toHaveCount(0);
  await backToResults(page).click();
});

Then("消去した投稿は結果一覧に残らず、残りの操作へフォーカスが戻る", async ({ page }) => {
  await expect(searchResults(page)).toBeVisible();
  await expect(searchResults(page).getByRole("article")).toHaveCount(0);
  await expect(searchBar(page)).toBeFocused();
});

When("検索結果を表示したままログアウトする", async ({ page }) => {
  await button(page, "ログアウト").click();
});

Then("検索条件と結果が即時に取り除かれログイン画面へ戻る", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await expect(searchResults(page)).toHaveCount(0);
  await expect(searchBar(page)).toHaveCount(0);
});
