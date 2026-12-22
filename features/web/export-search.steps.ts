import { expect, type Page } from "@playwright/test";
import type { DataTable } from "playwright-bdd";
import { type Demo, query, read, request, signIn } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";
import {
  type Archive,
  archiveOf,
  eraseDuringExport,
  expectNoSecrets,
  holdSavePicker,
  ids,
  installSavePicker,
  outcome,
  saveArchive,
  targets,
} from "./archive.ts";
import { button, open } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

// The search API follows docs/search-export.md of #84.
type Criteria = {
  term: string;
  selection: string[];
  includeThreads?: boolean;
  includeHistory?: boolean;
};
type SearchPage = { hits: { id: string }[]; nextCursor: string | null; indexPending: boolean };
const place = (channel: string) => ({ guildId: channel.slice(0, 1), nodeId: channel });
async function searchAll(demo: Demo, criteria: Criteria) {
  const { term, selection, includeThreads = true, includeHistory = false } = criteria;
  const found: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let indexPending = false;
  do {
    const response = await request(demo, "POST", "search", {
      scope: { selection: selection.map(place), includeThreads },
      condition: { type: "text", value: term },
      includeHistory,
      cursor,
    });
    expect(response.status, "検索API（#84）で検索できない").toBe(200);
    const page = (await response.json()) as SearchPage;
    found.push(...page.hits.map((hit) => hit.id));
    ({ nextCursor: cursor, indexPending } = page);
    pages++;
  } while (cursor !== null);
  return { ids: found.sort(), pages, indexPending };
}

// Accessible names follow #67. Options for threads and history are candidates in the same bar
// (docs/ui.md); their wording, the way to load more and the ID on a result are proposals to #67.
const searchBar = (page: Page) => page.getByRole("combobox", { name: "投稿を検索" });
const candidates = (page: Page) => page.getByRole("listbox", { name: "検索候補" });
const results = (page: Page) => page.getByRole("region", { name: "検索結果" });
const hits = (page: Page) => results(page).locator("[data-hit]");
type Pick = { typed: string; has: RegExp; not?: RegExp };
type Search = { server: string; channel: string; picks?: Pick[]; term: string };

async function searchOnScreen(page: Page, { server, channel, picks = [], term }: Search) {
  // Each search starts from the default scope, whatever the previous one selected.
  await open(page, () => page.reload());
  await button(page, server).click();
  await choose(page, channel);
  await expect(searchBar(page), "検索バー（#67）がない").toBeVisible();
  for (const { typed, has, not } of picks) {
    await searchBar(page).fill(typed);
    const options = candidates(page).getByRole("option").filter({ hasText: has });
    const option = not ? options.filter({ hasNotText: not }) : options;
    await option.getByRole("button").click();
    await searchBar(page).press("Escape");
    await expect(candidates(page)).toHaveCount(0);
  }
  await searchBar(page).fill(`${await searchBar(page).inputValue()} ${term}`.trim());
  await searchBar(page).press("Escape");
  await searchBar(page).press("Enter");
  await expect(results(page)).toBeVisible();
}
async function shownIds(page: Page, count: number) {
  const next = results(page).getByRole("button", { name: /続き/ });
  // The first page replaces the loading state. Afterwards every step must add results.
  if (count) await expect.poll(() => hits(page).count()).toBeGreaterThan(0);
  for (let shown = await hits(page).count(); shown < count; shown = await hits(page).count()) {
    if (await next.count()) await next.click();
    else await hits(page).last().scrollIntoViewIfNeeded();
    await expect.poll(() => hits(page).count()).toBeGreaterThan(shown);
  }
  await expect(next).toHaveCount(0);
  const shown = await hits(page).evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-hit")),
  );
  return shown.sort();
}
const exportResults = (page: Page) => button(page, "検索結果を書き出す").click();

const chatOf = (server: RegExp): Pick => ({
  typed: "雑談",
  has: new RegExp(`${server.source}[\\s\\S]*雑談|雑談[\\s\\S]*${server.source}`),
  not: /昼の部|夜の部/,
});
const chat = { server: "CASる", channel: "雑談" };
const ranges: Record<string, { screen: Omit<Search, "term">; api: Omit<Criteria, "term"> }> = {
  既定: { screen: chat, api: { selection: ["101"] } },
  スレッドを除外: {
    screen: { ...chat, picks: [{ typed: "threads", has: /スレッドを除外/ }] },
    api: { selection: ["101"], includeThreads: false },
  },
  Aの雑談と配下の1スレッド: {
    screen: { ...chat, picks: [chatOf(/CASる/), { typed: "昼の部", has: /昼の部/ }] },
    api: { selection: ["101", "151"] },
  },
  "1スレッドだけ": {
    screen: { server: "CASる", channel: "昼の部" },
    api: { selection: ["151"] },
  },
  AとBの雑談: {
    screen: { ...chat, picks: [chatOf(/CASる/), chatOf(/学祭準備室/)] },
    api: { selection: ["101", "201"] },
  },
};

type Post = { id: string; channel: string; content: string };
const festival: Post[] = ["101", "151", "152", "201", "301", "401"].map((channel) => ({
  // Beyond the safe integer range, like real IDs.
  id: `1430000000000000${channel}`,
  channel,
  content: `学祭の当日案内 ${channel}`,
}));
const late: Post = { id: "1430000000000000999", channel: "101", content: "学祭の追加連絡" };
const postIn = (channel: string) => festival.find((post) => post.channel === channel) as Post;
function insert(demo: Demo, posts: Post[]) {
  const values = (row: (post: Post, n: number) => string) => posts.map(row).join(",");
  query(
    demo,
    `begin;
     insert into messages(id,guild_id,channel_id,author,created_at) values ${values(
       ({ id, channel }, n) =>
         `('${id}','${channel.slice(0, 1)}','${channel}','合成','2026-05-01T09:00:00Z'::timestamptz+interval '${n} seconds')`,
     )};
     insert into message_revisions(message_id,revision,content,version_at) values ${values(
       ({ id, content }) => `('${id}',1,'${content}','2026-05-01T09:00:00Z')`,
     )};
     insert into search_outbox(message_id) values ${values(({ id }) => `('${id}')`)};
     commit`,
  );
}
const reflected = async (demo: Demo) => {
  await expect.poll(() => query(demo, "select count(*) from search_outbox")).toBe("0");
  demo.env.compose(
    "exec",
    "-T",
    "search",
    "curl",
    "-fsS",
    "-X",
    "POST",
    "http://localhost:9200/_refresh",
  );
};

Given(
  "4つのサーバーの「雑談」とAの配下の2スレッドに「学祭」の投稿が1件ずつ索引へ反映されている",
  async ({ demo }) => {
    await signIn(demo);
    query(
      demo,
      "insert into channels(guild_id,id,name,parent_id,kind,accessible) values ('1','151','昼の部','101','thread',true),('1','152','夜の部','101','thread',true)",
    );
    insert(demo, festival);
    await reflected(demo);
  },
);
const history = "メモを共有";
Given(
  "Aの「お知らせ」に「点検」の投稿が{int}件、Cの「雑談」に編集前だけ「メモを共有」を含む投稿が1件ある",
  async ({ demo }, count: number) => {
    insert(
      demo,
      Array.from({ length: count }, (_, n) => ({
        id: String(1440000000000000000n + BigInt(n)),
        channel: "102",
        content: `点検の記録 ${n}`,
      })),
    );
    expect((await request(demo, "PUT", "guilds/3", { enabled: true })).status).toBe(200);
    const path = "guilds/3/channels/301";
    expect((await request(demo, "POST", `${path}/simulate`)).status).toBe(200);
    const posts = await read<{ id: string; content: string }[]>(demo, `${path}/messages`);
    const edited = posts.find((post) => post.id !== postIn("301").id);
    expect(edited?.content).not.toContain(history);
    demo.messageId = edited?.id ?? null;
    await reflected(demo);
  },
);

// One comparison for every range: the API, the list on screen and the saved ZIP.
async function compare(
  page: Page,
  demo: Demo,
  screen: Search,
  api: Criteria,
  count: number,
  places: number,
  fixedIds?: string[],
): Promise<{ archive: Archive; pages: number }> {
  const expected = await searchAll(demo, api);
  expect(expected.ids).toHaveLength(count);
  if (fixedIds) expect(expected.ids).toEqual(fixedIds.slice().sort());
  expect(expected.indexPending).toBe(false);
  await searchOnScreen(page, screen);
  if (count) await expect.poll(() => hits(page).count()).toBeGreaterThan(0);
  if (expected.pages > 1) expect(await hits(page).count()).toBeLessThan(count);
  await exportResults(page);
  await expect(targets(page)).toHaveCount(places);
  const archive = await saveArchive(page);
  expect(ids(archive)).toEqual(fixedIds ? fixedIds.slice().sort() : expected.ids);
  expect(await shownIds(page, count)).toEqual(fixedIds ? fixedIds.slice().sort() : expected.ids);
  expect(archive.manifest).toMatchObject({
    version: 1,
    source: "search",
    selection: api.selection.map(place),
    includeThreads: api.includeThreads ?? true,
    indexPending: false,
    messageCount: count,
  });
  return { archive, pages: expected.pages };
}
Then(
  "次の範囲で「学祭」を検索して書き出すと、検索API、画面、ZIPの投稿IDが過不足なく一致する",
  async ({ page, demo }, table: DataTable) => {
    for (const { 範囲: name = "", 件数: count } of table.hashes()) {
      const range = ranges[name];
      if (!range) throw Error(`未定義の範囲: ${name}`);
      const term = "学祭";
      // Every place in these ranges holds exactly one matching post.
      const screen = { ...range.screen, term };
      const api = { ...range.api, term };
      const channels: Record<string, string[]> = {
        既定: ["101", "151", "152"],
        スレッドを除外: ["101"],
        Aの雑談と配下の1スレッド: ["101", "151", "152"],
        "1スレッドだけ": ["151"],
        AとBの雑談: ["101", "151", "152", "201"],
      };
      await compare(
        page,
        demo,
        screen,
        api,
        Number(count),
        Number(count),
        (channels[name] ?? []).map((channel) => `1430000000000000${channel}`),
      );
    }
  },
);
Then(
  "複数ページにわたる「点検」の{int}件も、検索API、画面、ZIPで一致する",
  async ({ page, demo }, count: number) => {
    const term = "点検";
    const screen = { server: "CASる", channel: "お知らせ", term };
    const { pages } = await compare(page, demo, screen, { term, selection: ["102"] }, count, 1);
    expect(pages, "1ページに収まり、続きを確かめていない").toBeGreaterThan(1);
  },
);
Then(
  "「メモを共有」は履歴を含めたときだけ1件見つかり、ZIPには編集前と最新の版がそろう",
  async ({ page, demo }) => {
    const api = { term: history, selection: ["301"] };
    const screen = { server: "制作スタジオ", channel: "雑談", term: history };
    expect((await searchAll(demo, api)).ids).toEqual([]);
    await searchOnScreen(page, screen);
    await expect(results(page)).toContainText(/該当する投稿はありません/);
    expect(await shownIds(page, 0)).toEqual([]);

    const picks = [{ typed: "history", has: /履歴/ }];
    const { archive } = await compare(
      page,
      demo,
      { ...screen, picks },
      { ...api, includeHistory: true },
      1,
      1,
    );
    expect(ids(archive)).toEqual([demo.messageId]);
    const saved = await read<{ content: string }[]>(
      demo,
      `guilds/3/channels/301/messages/${demo.messageId}`,
    );
    const contents = (versions: { content: string }[]) => versions.map((v) => v.content).sort();
    expect(saved).toHaveLength(2);
    expect(contents(archive.messages[0]?.versions ?? [])).toEqual(contents(saved));
    expectNoSecrets(demo, archive);
  },
);

const both: Criteria = { term: "学祭", selection: ["101", "201"] };
const inBoth = ["101", "151", "152", "201"].map((channel) => postIn(channel).id).sort();
When(
  "索引への反映が止まっている間に「学祭」の新着が届き、AとBの「雑談」を検索する",
  async ({ page, demo }) => {
    demo.env.compose("stop", "--timeout", "5", "bot");
    insert(demo, [late]);
    expect(await searchAll(demo, both)).toMatchObject({ ids: inBoth, indexPending: true });
    const range = ranges["AとBの雑談"];
    if (!range) throw Error("範囲が未定義です");
    await searchOnScreen(page, { ...range.screen, term: both.term });
  },
);
Then("新着は結果に出ず、反映待ちがあると検索APIと画面で分かる", async ({ page }) => {
  expect(await shownIds(page, inBoth.length)).toEqual(inBoth);
  await expect(results(page)).toContainText("反映を待っている");
});
async function erase(demo: Demo, channel: string) {
  const path = `guilds/${channel.slice(0, 1)}/channels/${channel}/messages/${postIn(channel).id}`;
  expect((await request(demo, "POST", `${path}/erasure`)).status).toBe(200);
}
When("一覧を開いたまま別の管理者がBの投稿を消去し、検索結果を書き出す", async ({ page, demo }) => {
  await erase(demo, "201");
  await exportResults(page);
  await expect(settings(page)).toContainText("反映待ち");
  await saveArchive(page);
});
Then(
  "消去した投稿と未反映の新着はZIPになく、反映待ちで不完全だと書き出す前後の画面とZIPで分かる",
  async ({ page }) => {
    const archive = archiveOf(page);
    expect(ids(archive)).toEqual(inBoth.filter((id) => id !== postIn("201").id));
    for (const gone of [postIn("201"), late]) {
      expect(archive.text).not.toContain(gone.id);
      expect(archive.text).not.toContain(gone.content);
    }
    expect(archive.manifest).toMatchObject({
      source: "search",
      complete: false,
      indexPending: true,
      missingAttachments: [],
    });
    await expect(outcome(page)).toContainText("反映待ち");
  },
);
When("検索結果の書き出し中に投稿が消去され、通信が中断する", async ({ page, demo }) => {
  await eraseDuringExport(page, () => erase(demo, "101"));
});
Then("失敗が表示され、消去した投稿は検索し直しても見つからない", async ({ demo }) => {
  expect((await searchAll(demo, both)).ids).toEqual(["151", "152"].map((c) => postIn(c).id));
});

Then(
  "合成検索の更新で古い保存操作が無効になり、残した階層だけを書き出せてログアウト後に再送できない",
  async ({ page, demo }) => {
    const url = demo.url;
    await page.addInitScript(() => {
      const read = Response.prototype.json;
      Response.prototype.json = async function () {
        const data = await read.call(this);
        if (this.headers.has("x-delayed-search")) {
          (window as any).__delayedRead = true;
        }
        return data;
      };
    });
    let release!: () => void;
    let observed!: () => void;
    const started = new Promise<void>((resolve) => {
      observed = resolve;
    });

    const exports: unknown[] = [];
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/guilds")
        return route.fulfill({
          json: [
            {
              id: "1",
              name: "合成",
              enabledSince: "2026-01-01T00:00:00.000Z",
              nodes: [
                {
                  id: "11",
                  name: "雑談",
                  parentId: null,
                  kind: "channel",
                  rule: "inherit",
                  accessible: true,
                  decision: "included",
                },
              ],
            },
          ],
        });
      if (path === "/api/exports") {
        exports.push(route.request().postDataJSON());
        return route.fulfill({ status: 200, contentType: "application/zip", body: "zip" });
      }
      if (path === "/api/search") {
        const body = JSON.stringify(route.request().postDataJSON());
        if (body.includes("遅延")) {
          observed();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          await route
            .fulfill({
              headers: { "x-delayed-search": "1" },
              json: { hits: [], nextCursor: null, indexPending: false },
            })
            .catch(() => {});

          return;
        }
        if (body.includes("失敗")) return route.fulfill({ status: 500, json: {} });
        return route.fulfill({ json: { hits: [], nextCursor: null, indexPending: false } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto(url);
    const input = searchBar(page);
    const exportButton = button(page, "検索結果を書き出す");
    const save = button(page, "ZIPを保存");
    const search = async (term: string) => {
      await input.fill(term);
      await input.press("Escape");
      await input.press("Enter");
    };
    await button(page, "手動取得").click();
    await search("最初");
    await expect(exportButton).toBeVisible();
    await exportButton.click();
    await expect(button(page, "手動取得")).toHaveAttribute("aria-pressed", "false");
    await expect(button(page, "書き出し")).toHaveAttribute("aria-pressed", "true");
    await expect(save).toBeEnabled();
    await search("id:abc");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(exportButton).toHaveCount(0);
    await expect(save).toBeDisabled();
    await search("再検索");
    await exportButton.click();
    await search("遅延");
    await started;
    await expect(exportButton).toHaveCount(0);
    await expect(save).toBeDisabled();
    await search("失敗");
    await expect(page.getByRole("alert").filter({ hasText: "検索" })).toBeVisible();
    await expect(exportButton).toHaveCount(0);
    await expect(save).toBeDisabled();
    const delayed = page.waitForResponse(
      (r) => r.url().endsWith("/api/search") && !!r.request().postData()?.includes("遅延"),
    );
    release();
    await (await delayed).finished();
    await page.waitForFunction(() => (window as any).__delayedRead);
    await expect(page.getByRole("alert").filter({ hasText: "検索" })).toBeVisible();
    await expect(exportButton).toHaveCount(0);
    await expect(save).toBeDisabled();
    await search("新規");
    await expect(exportButton).toBeVisible();
    await exportButton.click();
    await expect(save).toBeEnabled();
    const channel = page.getByRole("checkbox", { name: "雑談を書き出す", exact: true });
    await channel.check();
    await expect(settings(page)).toContainText("選択した場所");
    await exportButton.click();
    await expect(settings(page)).toContainText("検索結果");
    await holdSavePicker(page);
    await save.click();
    await expect.poll(() => page.evaluate(() => (window as any).__pickerRequests)).toBe(1);
    await search("別の検索");
    await expect(exportButton).toBeVisible();
    await expect(settings(page)).toContainText("選択した場所");
    await expect(channel).toBeChecked();
    await page.evaluate(async () => {
      await (window as any).__pickerRelease(false);
    });
    await expect(save).toBeEnabled();
    expect(await page.evaluate(() => (window as any).__archivePicker.opened)).toBe(false);
    expect(exports).toEqual([]);
    await installSavePicker(page);
    await save.click();
    await expect(outcome(page)).toContainText("manifest.json");
    expect(exports).toEqual([{ mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] }]);
    exports.length = 0;
    await channel.uncheck();
    await exportButton.click();
    await expect(save).toBeEnabled();
    await page.getByRole("region", { name: "検索範囲" }).getByRole("button").click();
    await search("範囲なし");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(exportButton).toHaveCount(0);
    await expect(save).toBeDisabled();
    await input.fill("雑談");
    await page.getByRole("option").filter({ hasText: "雑談" }).first().getByRole("button").click();
    await search("再選択");
    await exportButton.click();
    await holdSavePicker(page);
    await save.click();
    await expect.poll(() => page.evaluate(() => (window as any).__pickerRequests)).toBe(1);
    await button(page, "検索を閉じる").click();
    await page.evaluate(() => (window as any).__pickerRelease(false));
    await expect(save).toBeDisabled();
    await search("ログアウト前");
    await exportButton.click();
    await expect(save).toBeEnabled();
    await button(page, "ログアウト").click();
    await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
    await expect(save).toHaveCount(0);
    expect(exports).toEqual([]);
  },
);
