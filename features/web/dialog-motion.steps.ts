/// <reference lib="dom" />
import { expect, type Locator } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { assertOverlap, holdResponse, pauseAtMidpoint, resumeFades } from "./motion.steps.ts";

// Sample the frame in the browser before a slow CI runner can miss the transition.
async function midpoint(trigger: Locator, opening: boolean) {
  return trigger.evaluate((control, opening) => {
    type Frame = { opacity: number; positions: number[]; accessible: boolean };
    const button = control as HTMLElement;
    const opener = document.querySelector(".attachment-trigger") as HTMLElement;
    return new Promise<Frame>((resolve) => {
      const observer = new MutationObserver(() => {
        const dialog = document.querySelector("dialog");
        if (!dialog || dialog.open !== opening) return;
        observer.disconnect();
        const animations = dialog.getAnimations();
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
        }
        const rect = opener.getBoundingClientRect();
        resolve({
          opacity: Number(getComputedStyle(dialog).opacity),
          positions: Array.from(dialog.children, (part) => (part as HTMLElement).offsetTop),
          accessible: opener.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
          ),
        });
        for (const animation of animations) animation.play();
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributeFilter: ["open"],
      });
      button.focus();
      button.click();
    });
  }, opening);
}

When("添付設定を開いてから取り消す", async ({ page }) => {
  const start = await midpoint(page.getByRole("button", { name: "添付の保存設定" }), true);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("サイズ上限（バイト）")).toBeEditable();
  await expect(dialog).toHaveCSS("opacity", "1");
  const positions = await dialog.evaluate((el) =>
    Array.from(el.children, (part) => (part as HTMLElement).offsetTop),
  );
  const end = await midpoint(dialog.getByRole("button", { name: "キャンセル" }), false);
  for (const frame of [start, end]) {
    expect(frame.opacity).toBeGreaterThan(0);
    expect(frame.opacity).toBeLessThan(1);
    expect(frame.positions).toEqual(positions);
  }
  expect(start.accessible).toBe(false);
  expect(end.accessible).toBe(true);
});
Then("開く途中も閉じる途中も縦の配置を保ち、閉じる途中に背後の操作ができる", async ({ page }) => {
  const trigger = page.getByRole("button", { name: "添付の保存設定" });
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
});
Then("動きを減らす設定で添付設定をすぐに開き直せる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const trigger = page.getByRole("button", { name: "添付の保存設定" });
  for (let i = 0; i < 2; i++) {
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("サイズ上限（バイト）")).toBeEditable();
    expect(await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});
const loading = "設定を読み込んでいます…";
When("添付設定で読み込み中の案内が出るまで応答を保留する", async ({ page }) => {
  const held = await holdResponse(page, "**/attachment-policy");
  await page.getByRole("button", { name: "添付の保存設定" }).click();
  await held.ready;
  await expect(page.getByText(loading, { exact: true })).toHaveCSS("opacity", "1");
  await expect(page.locator(".crossfade > [aria-hidden=true]")).toHaveCount(0);
  await pauseAtMidpoint(page);
  await held.release();
});
Then("読み込み中の案内と取得結果が空白を挟まずに入れ替わる", async ({ page }) => {
  await assertOverlap(page, [".policy-status"], [loading, "ファイルの消去待ち　0 件"]);
  await resumeFades(page);
  await expect(page.getByText(loading)).toHaveCount(0);
});
