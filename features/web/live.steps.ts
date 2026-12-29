import { type BrowserContext, expect, type Page } from "@playwright/test";
import { query } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";
import { button, expectNotice, holdResponse, recordNotices } from "./interaction.ts";

async function writer(page: Page, context: BrowserContext) {
  await page
    .getByRole("navigation", { name: "チャンネル" })
    .getByRole("button", { name: "議事録", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "議事録" }).first()).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  const other = await context.newPage();
  await other.goto(page.url());
  const toggle = other.getByRole("switch", { name: "新着を保存" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  let sent = 0;
  // "erased" is how many of the sent posts have since been removed from the archive.
  return async (count: number, erased = 0) => {
    for (let i = 0; i < count; i++) {
      await button(other, "模擬投稿を送る").click();
      await expect(other.getByRole("article")).toHaveCount(++sent - erased);
    }
  };
}

When(
  "「議事録」を開いたまま、別の画面から新着保存を有効にして模擬投稿を送る",
  async ({ page, context }) => {
    await (await writer(page, context))(1);
  },
);
Then("開いたままの画面に投稿とリアクションの件数が現れる", async ({ page }) => {
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(
    page.getByRole("article").getByRole("button", { name: "👍 1件の詳細" }),
  ).toBeVisible();
});

let send: (count: number) => Promise<void>;
When(
  "投稿が画面に収まらない会話の末尾を開いたまま、別の画面から投稿を足す",
  async ({ page, context }) => {
    await page.setViewportSize({ width: 1024, height: 460 });
    send = await writer(page, context);
    await send(5);
    await expect(page.getByRole("article")).toHaveCount(5);
    await send(1);
  },
);
Then("開いたままの画面は最後の投稿まで進む", async ({ page }) => {
  await expect(page.getByRole("article")).toHaveCount(6);
  await expect(page.getByRole("article").last()).toBeInViewport({ ratio: 0.9 });
});
Then("先頭まで戻って読んでいる間の新着では位置が変わらない", async ({ page }) => {
  const list = page.getByRole("region", { name: "メッセージ一覧" });
  await list.evaluate((node) => {
    node.scrollTop = 0;
  });
  await send(1);
  await expect(page.getByRole("article")).toHaveCount(7);
  expect(await list.evaluate((node) => node.scrollTop)).toBe(0);
});

const timeline = (page: Page) => page.getByRole("article");
const listed = "**/channels/111/messages";
// Lets the screen ask about changes only when the scenario says so.
async function gateChanges(page: Page) {
  const waiting: (() => Promise<void>)[] = [];
  let open = true;
  await page.route("**/api/changes", (route) => {
    if (open) return route.continue();
    waiting.push(() => route.continue());
  });
  return {
    close: () => {
      open = false;
    },
    ask: async () => {
      open = true;
      await Promise.all(waiting.splice(0).map((go) => go()));
    },
  };
}

Then("送信後の読み直しに自動の読み直しが割り込んでも保存の通知が出る", async ({ page }) => {
  await recordNotices(page);
  await page.reload();
  await page
    .getByRole("navigation", { name: "チャンネル" })
    .getByRole("button", { name: "議事録", exact: true })
    .click();
  const toggle = page.getByRole("switch", { name: "新着を保存" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  const changes = await gateChanges(page);
  changes.close();
  // The first read after sending is the one of the sender; the next one follows the change.
  const own = await holdResponse(page, listed);
  await button(page, "模擬投稿を送る").click();
  await own.ready;
  const followed = page.waitForResponse(listed);
  await changes.ask();
  await followed;
  await expectNotice(page, "新着を1件保存しました", () => own.release());
});

Then(
  "削除の応答前の変更では一覧を読み直さず、完了後に通知と新着が現れる",
  async ({ page, context }) => {
    await recordNotices(page);
    await page.reload();
    const send = await writer(page, context);
    await send(1);
    await expect(timeline(page)).toHaveCount(1);
    const erasure = await holdResponse(page, "**/channels/111/messages/*");
    await button(page, "投稿を削除").click();
    await button(page, "削除する").click();
    await erasure.ready;
    let reads = 0;
    page.on("request", (request) => {
      if (/\/channels\/111\/messages$/.test(request.url())) reads++;
    });
    const noticed = page.waitForResponse("**/api/guilds");
    await send(1, 1);
    await noticed;
    // Two more polls give a reload started by that change the time to reach the list.
    await page.waitForResponse("**/api/changes");
    await page.waitForResponse("**/api/changes");
    expect(reads).toBe(0);
    await expectNotice(page, "保存した投稿を削除しました", () => erasure.release());
    await expect(timeline(page)).toHaveCount(1);
  },
);

Then("保存設定の失敗の表示が別の画面の投稿の反映後も残る", async ({ page, context }) => {
  const send = await writer(page, context);
  await page.route("**/api/guilds/**", (route) =>
    route.request().method() === "GET"
      ? route.fallback()
      : route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
  );
  await expect(page.getByRole("switch", { name: "新着を保存" })).toBeChecked();
  await page.getByRole("switch", { name: "新着を保存" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  const reflected = page.waitForResponse("**/api/guilds");
  await send(1);
  await reflected;
  await page.waitForResponse("**/api/changes");
  await expect(alert).toBeVisible();
});

Then(
  "開いたままの投稿が、後からの編集とDiscordでの削除と消去に追いつく",
  async ({ page, context, demo }) => {
    await (await writer(page, context))(1);
    const shown = timeline(page);
    await expect(shown).toHaveCount(1);
    query(demo, "update message_revisions set content = '書き直した合成の本文'");
    await expect(shown).toContainText("書き直した合成の本文");
    query(demo, "update messages set deleted_at = now()");
    await expect(shown).toContainText("Discordで削除済み");
    query(demo, "update message_reactions set count = 2");
    await expect(shown.getByRole("button", { name: "👍 2件の詳細" })).toBeVisible();
    const id = await shown.getAttribute("data-message-id");
    const erased = await page.request.delete(
      `${demo.url}/api/guilds/1/channels/111/messages/${id}`,
      { headers: { "x-casru": "1", "x-casru-execute": "1" } },
    );
    expect(erased.status()).toBe(200);
    await expect(shown).toHaveCount(0);
  },
);

Then(
  "開いたままの画面の一覧に追加と新しい名前が現れ、別の画面で変えたルールが選ばれる",
  async ({ page, context, demo }) => {
    await writer(page, context);
    const nav = page.getByRole("navigation", { name: "チャンネル" });
    query(
      demo,
      "insert into channels (guild_id, id, name, kind, accessible, position) values ('1', '199', '追加した合成の場所', 'channel', true, 99)",
    );
    await expect(nav.getByRole("button", { name: "追加した合成の場所" })).toBeVisible();
    query(demo, "update channels set name = '改名した合成の場所' where id = '199'");
    await expect(nav.getByRole("button", { name: "改名した合成の場所" })).toBeVisible();
    const excluded = page.getByRole("radio", { name: /^除外する/ });
    await expect(excluded).not.toBeChecked();
    query(demo, "insert into scope_rules (guild_id, id, rule) values ('1', '111', 'exclude')");
    await expect(excluded).toBeChecked();
  },
);

Then(
  "問い合わせが失敗した間の投稿は回復後に現れ、期限切れではログイン画面になる",
  async ({ page, context }) => {
    const send = await writer(page, context);
    let status = 500;
    let failed = 0;
    await page.route("**/api/changes", (route) => {
      if (!status) return route.continue();
      failed++;
      return route.fulfill({ status, contentType: "application/json", body: "{}" });
    });
    await expect.poll(() => failed).toBeGreaterThan(0);
    await send(1);
    await expect(timeline(page)).toHaveCount(0);
    status = 0;
    await expect(timeline(page)).toHaveCount(1);
    status = 401;
    await expect(page.getByLabel("パスワード")).toBeVisible();
  },
);
