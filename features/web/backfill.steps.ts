import { expect, type Page } from "@playwright/test";
import type { environment } from "../../tools/environment.ts";
import { Then, When } from "../fixtures.ts";
import { button, open } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

const toggle = (page: Page) => page.getByRole("switch", { name: "新着を保存" });
const check = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: name + "を取得", exact: true });
const manual = (page: Page) => button(page, "手動取得");
const submit = (page: Page) => button(page, "取得を開始");
const query = (env: ReturnType<typeof environment>, sql: string) =>
  env.compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-U",
    "archive",
    "-d",
    "archive",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql,
  );
When("2つのサーバーを有効にして手動取得で別の場所を選びながら閲覧する", async ({ page }) => {
  const enable = async () => {
    await toggle(page).click();
    await expect(toggle(page)).toBeChecked();
    await expect(toggle(page)).toBeEnabled();
  };
  await enable();
  await button(page, "学祭準備室").click();
  await enable();
  await expect(manual(page)).toBeVisible();
  await manual(page).click();
  await check(page, "春の展示会").check();
  await button(page, "CASる").click();
  await check(page, "議事録").check();
  await expect(check(page, "春の展示会")).toBeChecked();
  await check(page, "会計").check();
  await choose(page, "作品共有");
  await expect(check(page, "議事録")).toBeChecked();
  await expect(settings(page)).toContainText("4か所");
});
When(
  "正の整数にならない件数を訂正して各2件の依頼を送信し通信を再試行する",
  async ({ page, demo }) => {
    await settings(page).getByText("件数指定", { exact: true }).click();
    await expect(page.getByRole("radio", { name: /件数指定/ })).toBeChecked();
    const field = page.getByRole("textbox", { name: "各対象の新規件数" });
    for (const value of ["0", "-3", "1.5", ""]) {
      await field.fill(value);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(submit(page)).toBeDisabled();
    }
    await field.fill("2");
    await expect(field).toBeFocused();
    await expect(submit(page)).toBeEnabled();
    demo.env.compose("stop", "bot");
    const ids: string[] = [];
    await page.route("**/api/backup-jobs", async (route) => {
      const request = route.request();
      if (request.method() !== "POST") return route.continue();
      ids.push(request.postDataJSON().requestId);
      if (ids.length === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(202);
        return route.abort();
      }
      return route.continue();
    });
    await submit(page).click();
    await button(page, "再送する").click();
    await expect.poll(() => ids.length).toBe(2);
    expect(ids[0]).toEqual(ids[1]);
    await button(page, "取得履歴").click();
    await expect(page.getByRole("dialog", { name: "取得履歴" })).toContainText("待機中");
    await page.keyboard.press("Escape");
  },
);
Then("依頼は1件でチャンネルと配下のスレッドの重複はない", async ({ demo }) => {
  expect(query(demo.env, "select count(*),max(message_limit) from backup_jobs")).toBe("1|2");
  expect(
    query(demo.env, "select guild_id,channel_id from backup_job_targets order by channel_id"),
  ).toBe("1|111\n1|112\n1|114\n2|212");
});
When("実行中のBotが止まり管理画面を開き直す", async ({ page, demo }) => {
  query(
    demo.env,
    "update backup_job_targets set state='running' where channel_id='111';update backup_jobs set generation=1,lease_until=clock_timestamp()-interval '1 second'",
  );
  demo.env.compose("up", "--no-deps", "--wait", "bot");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, () => page.reload());
  await manual(page).click();
  await expect(settings(page).getByText("中断・部分完了 1件")).toBeVisible();
});
Then(
  "中断した依頼を手動で再開でき、場所ごとに走査数、追加数と理由が分かる",
  async ({ page, demo }) => {
    await button(page, "取得履歴").click();
    await button(page, "再開する").click();
    await expect(page.getByRole("dialog", { name: "取得履歴" })).toContainText("部分完了");
    const report = page
      .getByRole("dialog", { name: "取得履歴" })
      .getByRole("region", { name: "対象別の進捗" });
    await expect(report).toContainText(/議事録.*2件走査.*2件追加/s);
    await expect(report).toContainText(/春の展示会.*1件走査.*1件追加.*終端/s);
    await expect(report).toContainText(/会計.*権限不足/s);
    query(
      demo.env,
      "insert into attachments(message_id,id,name,size,status) select id,'9988','unavailable.png',42,'failed' from messages limit 1",
    );
  },
);
Then(
  "取得したスレッドを開いても進捗が消えず、取得モードを閉じて通常の管理に戻れる",
  async ({ page }) => {
    await page.keyboard.press("Escape");
    await choose(page, "春の展示会");
    await expect(page.getByRole("article")).toHaveCount(1);
    await button(page, "取得履歴").click();
    await expect(page.getByRole("dialog", { name: "取得履歴" })).toContainText("部分完了");
    await expect(page.getByRole("dialog", { name: "取得履歴" })).toContainText("unavailable.png");
    await page.keyboard.press("Escape");
    await button(page, "自動取得").click();
    await expect(toggle(page)).toBeChecked();
    await expect(check(page, "議事録")).toHaveCount(0);
  },
);
const row = (page: Page) => button(page, "議事録");
When("「議事録」の取得がBotで実行中になっている", async ({ page, demo }) => {
  demo.env.compose("stop", "bot");
  await toggle(page).click();
  await expect(toggle(page)).toBeChecked();
  query(
    demo.env,
    "with j as (insert into backup_jobs (id,selection,requested_at,generation,lease_until) values (gen_random_uuid(),'[]',now(),1,now()+interval '1 hour') returning id) insert into backup_job_targets (job_id,guild_id,channel_id,state) select id,'1','111','running' from j",
  );
});
When("管理画面を開き直す", async ({ page }) => {
  await open(page, () => page.reload());
});
Then("手動取得を開かずに「議事録」の行で取得中と分かる", async ({ page }) => {
  await expect(row(page)).toHaveAccessibleDescription(/手動取得中・期間の0%/);
});
When("「議事録」の取得が完了する", async ({ demo }) => {
  query(
    demo.env,
    "update backup_job_targets set state='completed';update backup_jobs set lease_until=null",
  );
});
Then("「議事録」の行の取得中の表示が消える", async ({ page }) => {
  await expect(row(page)).not.toHaveAccessibleDescription(/手動取得中/);
});
