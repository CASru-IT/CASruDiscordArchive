import { expect } from "@playwright/test";
import { Then, When } from "../fixtures.ts";
import { button, open } from "./interaction.ts";
import { settings } from "./settings.steps.ts";

When("手動取得の選択を残したまま運営を除外して議事録を例外として自動更新する", async ({ page }) => {
  await button(page, "手動取得").click();
  await page.getByRole("checkbox", { name: "会計を取得" }).check();
  await expect(button(page, "ベクトル化")).toBeVisible({ timeout: 3500 });
  await button(page, "ベクトル化").click();
  const toggle = page.getByRole("switch", { name: "自動更新" });
  await expect(toggle).toBeVisible({ timeout: 3500 });
  await expect(toggle).not.toBeChecked();
  await button(page, "運営").click();
  await settings(page)
    .getByText("除外する", { exact: true })
    .filter({ visible: true })
    .last()
    .click();
  await expect(page.getByRole("radio", { name: /除外する/ })).toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await button(page, "議事録").click();
  await expect(settings(page).getByText("更新対象外", { exact: true })).toBeVisible();
  await settings(page).getByText("例外として更新", { exact: true }).click();
  await expect(page.getByRole("radio", { name: /例外として更新/ })).toBeChecked();
  const active = async () =>
    (
      (await (await page.request.get(new URL("/api/vector-updates", page.url()).href)).json()) as {
        channelId: string;
      }[]
    ).map((t) => t.channelId);
  const ids = await active();
  expect(ids).toContain("111");
  expect(ids).not.toContain("114");
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(await active()).toEqual([]);
  await toggle.click();
  await expect(toggle).toBeChecked();
  expect(await active()).toEqual(ids);
  await button(page, "バックアップ").click();
  await button(page, "手動取得").click();
  await expect(page.getByRole("checkbox", { name: "会計を取得" })).toBeChecked();
  await button(page, "保存設定").click();
  await expect(page.getByRole("switch", { name: "新着を保存" })).not.toBeChecked();
});

Then(
  "手動構築で選んだ別の場所と件数だけを送信し、中断後に再開して不足を補える",
  async ({ page }) => {
    const inputs: { requestId: string; limit: number; selection: unknown }[] = [];
    let resumes = 0;
    const id = crypto.randomUUID();
    const target = {
      guildId: "1",
      channelId: "114",
      generated: 2,
      missing: 1,
      done: true,
      reasons: ["caption.invalid"],
    };
    await page.route("**/api/vector-jobs", async (route) => {
      if (route.request().method() === "POST") {
        inputs.push(route.request().postDataJSON());
        return route.fulfill({ status: 202, json: { id } });
      }
      return route.fulfill({
        json: inputs.length
          ? [
              {
                id,
                requestedAt: "2026-01-01T00:00:00Z",
                limit: 2,
                state: resumes ? "partial" : "interrupted",
                reason: resumes ? null : "unavailable",
                targets: [target],
              },
            ]
          : [],
      });
    });
    await page.route("**/api/vector-jobs/*/resume", async (route) => {
      expect(route.request().url()).toContain(id);
      resumes++;
      return route.fulfill({ status: 202, json: { id } });
    });
    const panel = async () => {
      await button(page, "ベクトル化").click();
      await button(page, "手動構築").click();
    };
    await panel();
    await expect(page.getByRole("checkbox", { name: "議事録を構築" })).not.toBeChecked();
    await page.getByRole("checkbox", { name: "会計を構築" }).check();
    await settings(page)
      .getByText("件数指定", { exact: true })
      .filter({ visible: true })
      .last()
      .click();
    const count = page.getByRole("textbox", { name: "各対象の未構築投稿数" });
    await count.fill("0");
    await expect(button(page, "構築を開始")).toBeDisabled();
    await count.fill("2");
    await expect(count).toBeFocused();
    await button(page, "構築を開始").click({ clickCount: 2 });
    await expect(settings(page)).toContainText("中断");
    expect(inputs).toEqual([
      { requestId: expect.any(String), limit: 2, selection: [{ guildId: "1", nodeId: "114" }] },
    ]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, () => page.reload());
    await panel();
    await button(page, "再開する").click();
    await expect(settings(page)).toContainText("一部未完了");
    expect(resumes).toBe(1);
    await expect(settings(page)).toContainText("画像説明");
    await button(page, "不足分を補う").click();
    await expect.poll(() => inputs.length).toBe(2);
    expect(inputs[1]?.requestId).not.toBe(inputs[0]?.requestId);
    expect(inputs[1]?.selection).toEqual(inputs[0]?.selection);
    expect(inputs[1]?.limit).toBe(null);
  },
);
