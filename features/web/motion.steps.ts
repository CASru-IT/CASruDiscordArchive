/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { expect, type Page } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { choose } from "./settings.steps.ts";

const title = "main header h2";
const labels = [title, ".intro h2", ".settings .setting-line .truncate"];
const states = [".effective .capture-status", ".result .capture-status"];
const send = (page: Page) => page.getByRole("button", { name: "模擬投稿を送る" });

// Capture the midpoint in the page so CI load cannot skip a short transition between assertions.
export async function pauseAtMidpoint(page: Page) {
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const layers = document.querySelectorAll(".crossfade > [aria-hidden=true]");
      if (!layers.length) return;
      for (const node of document.querySelectorAll(".crossfade > span")) {
        for (const animation of node.getAnimations()) {
          animation.pause();
          animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
        }
      }
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

export async function assertOverlap(page: Page, selectors: string[], names: string[]) {
  const current = names.at(-1) ?? "";
  for (const selector of selectors) {
    const label = page.locator(selector);
    await expect(label).toContainText(current);
    const layers = await label.locator(".crossfade > span").evaluateAll((elements) =>
      elements.map((el) => ({
        text: el.textContent,
        opacity: Number(getComputedStyle(el).opacity),
        hidden: el.getAttribute("aria-hidden") === "true",
      })),
    );
    expect(layers.map((l) => l.text)).toEqual(names);
    expect(layers.map((l) => l.hidden)).toEqual(names.map((n) => n !== current));
    for (const layer of layers) expect(layer.opacity).toBeGreaterThan(0);
    expect(layers.reduce((sum, layer) => sum + layer.opacity, 0)).toBeCloseTo(1, 1);
  }
}

export async function resumeFades(page: Page) {
  await page.evaluate(() => {
    for (const a of document.getAnimations()) if (a.playState === "paused") a.play();
  });
  await expect(page.locator(".crossfade > [aria-hidden=true]")).toHaveCount(0);
}

When("「議事録」から「運営相談」へ切り替える", async ({ page }) => {
  await choose(page, "議事録");
  await expect(page.locator(title)).toHaveText("議事録");
  await expect(send(page)).toBeEnabled();
  await expect(page.locator(".crossfade > [aria-hidden=true]")).toHaveCount(0);
  await pauseAtMidpoint(page);
  await choose(page, "運営相談");
});
Then(
  "中央の見出しと保存設定で新旧の名前が重なり、操作できるのは最新の表示だけである",
  async ({ page }) => {
    await expect(page.getByRole("heading", { name: "運営相談", exact: true })).toHaveCount(2);
    await expect(page.getByRole("heading", { name: "議事録", exact: true })).toHaveCount(0);
    await expect(page.locator(".conversation")).toHaveCSS("opacity", "1");
    await expect(page.locator(".settings fieldset")).toHaveCount(1);
    await assertOverlap(page, labels, ["議事録", "運営相談"]);
  },
);
Then("切り替えの途中で別のチャンネルを選んでも文字の濃さが保たれる", async ({ page }) => {
  await pauseAtMidpoint(page);
  await choose(page, "デザイン");
  await assertOverlap(page, labels, ["議事録", "運営相談", "デザイン"]);
  await resumeFades(page);
  await choose(page, "運営相談");
  await expect(page.locator(title)).toHaveText("運営相談");
});
When("新着の保存を有効にする", async ({ page }) => {
  await pauseAtMidpoint(page);
  await page.getByRole("switch", { name: "新着を保存" }).click();
});
Then("保存状態も文字が消える瞬間を挟まず切り替わる", async ({ page }) => {
  await assertOverlap(page, states, ["保存停止中", "保存対象"]);
  await resumeFades(page);
});
export async function holdResponse(page: Page, url: string) {
  let resume!: () => void;
  let captured!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    captured = resolve;
  });
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      captured();
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return {
    ready,
    async release() {
      const done = page.waitForResponse(url);
      resume();
      const response = await done;
      expect(response.ok()).toBe(true);
      await response.finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    },
  };
}

Then("送信結果を待たずに別のチャンネルを選んでも最新の表示だけが残る", async ({ page }) => {
  const held = await holdResponse(page, "**/simulate");
  await send(page).click();
  await held.ready;
  await choose(page, "議事録");
  await choose(page, "お知らせ");
  await choose(page, "議事録");
  await held.release();
  await expect(page.locator(title)).toHaveText("議事録");
  await expect(send(page)).toBeEnabled();
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByRole("status")).toBeEmpty();
});
Then("動きを減らす設定では以前の文字もアニメーションも残らない", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await choose(page, "運営相談");
  await expect(page.locator(title)).toHaveText("運営相談");
  await expect(page.getByRole("article")).toHaveCount(1);
  expect(
    await page
      .locator(".crossfade")
      .evaluateAll((labels) => labels.some((el) => el.getAnimations({ subtree: true }).length > 0)),
  ).toBe(false);
  await expect(page.locator(".crossfade > [aria-hidden=true]")).toHaveCount(0);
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
