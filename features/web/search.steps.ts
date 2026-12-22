import { expect, type Page } from "@playwright/test";
import { fetchHistory, query, request, signIn } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";
import { button, expectReducedMotion, modal, open } from "./interaction.ts";
import { choose, settings } from "./settings.steps.ts";

// UI acceptance boundary for #67.
// Real search execution depends on #84 (search API) and around-message timeline loading;
// do not hardcode undecided HTTP routes or wire schemas in this step file.
// Starting the search service and waiting for its index also belong to that connection.
type Opened = { term: string; body: string; scrollTop: number };
const openedHits = new WeakMap<Page, Opened>();
const opened = (page: Page) => {
  const value = openedHits.get(page);
  if (!value) throw Error("検索結果から投稿を開いていません");
  return value;
};
const searchBar = (page: Page) => page.getByRole("combobox", { name: "投稿を検索" });
const candidateList = (page: Page) => page.getByRole("listbox", { name: "検索候補" });
const searchResults = (page: Page) => page.getByRole("region", { name: "検索結果" });
const searchScope = (page: Page) => page.getByLabel("検索範囲", { exact: true });
// One locator for a result before opening, after returning and after erasure.
const hit = (page: Page, text: string) =>
  searchResults(page).getByRole("button").filter({ hasText: text });
const highlighted = (page: Page) => page.locator("article[data-highlighted='true']");
const backToResults = (page: Page) => button(page, "検索結果へ戻る");
const manualCheck = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: `${name}を取得`, exact: true });

// Enter picks the active candidate while the list is open, and searches once it is closed.
async function search(page: Page, term: string) {
  const input = searchBar(page);
  await expect(input).toBeVisible();
  await input.fill(term);
  await input.press("Escape");
  await expect(candidateList(page)).toHaveCount(0);
  await expect(input).toHaveValue(term);
  await input.press("Enter");
  await expect(searchResults(page)).toBeVisible();
}

// Wait for indexing and make completed writes visible before sending a search.
async function waitForSearchIndex(demo: Parameters<typeof query>[0]) {
  await expect
    .poll(() =>
      query(
        demo,
        "select initialized::text || '|' || (select count(*) from search_outbox)::text from search_indexes where state='active'",
      ),
    )
    .toBe("true|0");
  const response = JSON.parse(
    demo.env.compose(
      "exec",
      "-T",
      "search",
      "curl",
      "-fsS",
      "-X",
      "POST",
      "http://localhost:9200/posts-*/_refresh",
    ),
  ) as { _shards: { failed: number } };
  expect(response._shards.failed).toBe(0);
}

// The simulated post is edited right after it arrives, so take the word from the version on screen.
// Stop at the first symbol: the query syntax is not decided yet.
async function displayedTerm(page: Page) {
  const body = await page.getByRole("article").last().locator("p").innerText();
  const term = body.match(/^[\p{L}\p{N}]+/u)?.[0];
  if (!term) throw Error("表示中の本文から検索語を取れません");
  return term;
}

async function sendPost(page: Page, name: string) {
  await choose(page, name);
  const toggle = page.getByRole("switch", { name: "新着を保存" });
  if (!(await toggle.isChecked())) {
    await toggle.click();
    await expect(toggle).toBeChecked();
  }
  await button(page, "模擬投稿を送る").click();
  await expect(page.getByRole("article")).toHaveCount(1);
}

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
    const options = candidateList(page).getByRole("option");
    const texts = await options.allInnerTexts();
    // Another server's channel of the same name cannot come from the default scope.
    const target = texts.findIndex(
      (text) =>
        text.includes("学祭準備室") && text.includes("議事録") && !text.includes("春の展示会"),
    );
    expect(target, "別のサーバーの「議事録」が候補にない").toBeGreaterThanOrEqual(0);
    const chosen = searchScope(page)
      .filter({ hasText: "学祭準備室" })
      .filter({ hasText: "議事録" });
    await expect(chosen).toHaveCount(0);
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
    await input.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await input.press("ArrowUp");
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
    for (let i = 0; i < target; i++) await input.press("ArrowDown");
    await expect(options.nth(target)).toHaveAttribute("aria-selected", "true");
    await input.press("Enter");
    await expect(candidateList(page)).toHaveCount(0);
    await expect(chosen).toBeVisible();
    await expect(searchResults(page)).toHaveCount(0);

    await input.fill("議事録");
    await expect(candidateList(page)).toBeVisible();
    await input.press("Escape");
    await expect(candidateList(page)).toHaveCount(0);
    await expect(input).toBeFocused();
  },
);

When("検索を実行して中央を結果一覧に切り替える", async ({ page }) => {
  await search(page, "議事録");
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

When("保存済みの投稿を検索して結果一覧の途中から該当投稿を開く", async ({ page, demo }) => {
  const count = 120;
  await signIn(demo);
  expect((await request(demo, "PUT", "guilds/1", { enabled: true })).status).toBe(200);
  await fetchHistory(demo, "101", count);
  await open(page, () => page.reload());
  await choose(page, "雑談");
  await expect(page.getByRole("article")).toHaveCount(100);

  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  const conversation = page.locator(".conversation");
  const bounds = await conversation.boundingBox();
  const header = await page.locator(".timeline > header").boundingBox();
  if (!bounds || !header) throw Error("会話の位置が不明です");
  expect(bounds.y).toBeCloseTo(header.y + header.height, 0);
  await conversation.evaluate((el) => {
    const baseline = el.getBoundingClientRect();
    const results = document.querySelector(".search-results");
    if (!results) throw Error("検索一覧がありません");
    const check = () => {
      const rect = el.getBoundingClientRect();
      if (rect.y !== baseline.y || rect.height !== baseline.height)
        el.setAttribute("data-shift", "conversation");
      const row = results.querySelector(".search-hit");
      const title = results.querySelector(".results-title");
      if (
        row &&
        title &&
        Math.abs(row.getBoundingClientRect().top - title.getBoundingClientRect().bottom) > 1
      )
        el.setAttribute("data-shift", "result");
    };
    let frame = 0;
    const measure = () => {
      check();
      frame = requestAnimationFrame(measure);
    };
    measure();
    const mutations = new MutationObserver(check);
    mutations.observe(results, { childList: true, subtree: true, attributes: true });
    el.addEventListener(
      "stop-measuring",
      () => {
        check();
        cancelAnimationFrame(frame);
        mutations.disconnect();
      },
      { once: true },
    );
  });
  const before = await page.getByRole("article").last().boundingBox();
  await searchBar(page).fill("議事録");
  await expect(candidateList(page)).toBeVisible();
  expect(await page.getByRole("article").last().boundingBox()).toEqual(before);
  await search(page, term);
  await expect(hit(page, term).first()).toBeVisible();
  await expect.poll(() => conversation.boundingBox()).toEqual(bounds);
  const first = hit(page, term).first();
  await expect
    .poll(() =>
      first.evaluate(
        (el) =>
          el.getBoundingClientRect().top -
          (el.closest(".search-results")?.querySelector(".results-title")?.getBoundingClientRect()
            .bottom ?? 0),
      ),
    )
    .toBe(0);
  await expect(searchResults(page).getByRole("heading", { name: /検索結果/ })).toContainText(
    "100件を表示",
  );
  expect(await conversation.getAttribute("data-shift")).toBeNull();
  await button(page, "続きを読み込む").click();
  await expect(hit(page, term)).toHaveCount(count);
  const list = searchResults(page);
  const scrollTop = await list.evaluate((el) => {
    el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
    return el.scrollTop;
  });
  expect(scrollTop, "結果一覧がスクロールできる件数になっていない").toBeGreaterThan(0);
  // Clicking a result that is already in view keeps the position being tested.
  const area = await list.boundingBox();
  if (!area) throw Error("検索結果が表示されていません");
  const index = await hit(page, term).evaluateAll(
    (rows, { top, bottom }) =>
      rows.findIndex((row) => {
        const box = row.getBoundingClientRect();
        return box.top >= top && box.bottom <= bottom;
      }),
    { top: area.y, bottom: area.y + area.height },
  );
  expect(index, "先頭以外の投稿が見えていない").toBeGreaterThan(0);
  const target = hit(page, term).nth(index);
  // Every synthetic body ends with its own number.
  const body = (await target.innerText()).match(/展示会の準備メモ（\d+）/)?.[0];
  if (!body) throw Error("開く投稿の本文を特定できません");
  await expect(hit(page, body)).toHaveCount(1);
  // The browser may adjust a fractional pixel while aiming. Save the exact position
  // seen by the click handler, before the results start collapsing.
  await list.evaluate((el) => {
    el.addEventListener(
      "click",
      () => {
        el.dataset.clickedScroll = String(el.scrollTop);
      },
      { capture: true, once: true },
    );
  });
  await target.click();
  const clickedScroll = await page.locator(".search-results").evaluate((el: HTMLElement) => {
    if (el.dataset.clickedScroll === undefined) throw Error("クリック位置を記録できません");
    return Number(el.dataset.clickedScroll);
  });
  openedHits.set(page, { term, body, scrollTop: clickedScroll });
});

Then(
  "該当チャンネルの投稿が強調され、検索結果へ戻ると条件と一覧位置とフォーカスが復元される",
  async ({ page }) => {
    const { term, body, scrollTop } = opened(page);
    await expect(highlighted(page)).toHaveCount(1);
    await expect(highlighted(page)).toContainText(body);
    await expect(highlighted(page)).toBeInViewport();
    await backToResults(page).click();
    await expect(searchResults(page)).toBeVisible();
    await expect(searchBar(page)).toHaveValue(term);
    await expect.poll(() => searchResults(page).evaluate((el) => el.scrollTop)).toBe(scrollTop);
    await expect(hit(page, body)).toBeFocused();
    const conversation = page.locator(".conversation");
    await conversation.evaluate((el) =>
      Promise.allSettled(el.getAnimations().map((animation) => animation.finished)),
    );
    await conversation.dispatchEvent("stop-measuring");
    expect(await conversation.getAttribute("data-shift")).toBeNull();
  },
);

Then("検索結果の件数と投稿日時と本文の一致箇所を見分けられる", async ({ page }) => {
  const { term, body } = opened(page);
  const target = hit(page, body);
  await expect(searchResults(page).getByRole("heading", { name: /検索結果/ })).toHaveText(
    /^検索結果\s*120件$/,
  );
  const minute = Number(body.match(/（(\d+)）$/)?.[1]) - 3000;
  const created = new Date(Date.UTC(2024, 9, 1, 0, minute));
  await expect(target.locator("time")).toHaveAttribute("datetime", created.toISOString());
  const local = await page.evaluate((date) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }, created);
  await expect(target.locator("time")).toBeVisible();
  await expect(target.locator("time")).toHaveText(local);
  const match = target.locator("mark").first();
  await expect(match).toHaveText(term);
  await expect(match).toBeVisible();
});

Then("動きを減らす設定で検索結果と会話を往復しても演出が残らず操作できる", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await hit(page, opened(page).body).click();
  await expect(highlighted(page)).toHaveCount(1);
  await expectReducedMotion(page.getByRole("main"));
  await backToResults(page).click();
  await expect(searchResults(page)).toBeVisible();
  await expectReducedMotion(page.getByRole("main"));
});

When("検索結果から開いた投稿を削除確定して結果一覧へ戻る", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, term);
  await expect(hit(page, term)).toHaveCount(1);
  openedHits.set(page, { term, body: term, scrollTop: 0 });
  await hit(page, term).click();
  await expect(highlighted(page)).toContainText(term);
  await button(page, "投稿を削除").click();
  await modal(page).getByRole("button", { name: "削除する", exact: true }).click();
  await expect(modal(page)).toHaveCount(0);
  await backToResults(page).click();
});

Then("消去した投稿は結果一覧に残らず、残りの操作へフォーカスが戻る", async ({ page }) => {
  await expect(searchResults(page)).toBeVisible();
  const { body } = opened(page);
  await expect(hit(page, body)).toHaveCount(0);
  await expect(searchResults(page)).not.toContainText(body);
  await expect(searchBar(page)).toBeFocused();
});

When("検索結果を表示したままログアウトする", async ({ page, demo }) => {
  // Start a new search in the other channel; the previous scope stays pinned until closed.
  await button(page, "検索を閉じる").click();
  await sendPost(page, "お知らせ");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, term);
  await expect(hit(page, term)).toHaveCount(1);
  openedHits.set(page, { term, body: term, scrollTop: 0 });
  await button(page, "ログアウト").click();
});

Then("検索条件と結果が即時に取り除かれログイン画面へ戻る", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "管理画面にログイン" })).toBeVisible();
  await expect(searchResults(page)).toHaveCount(0);
  await expect(searchBar(page)).toHaveCount(0);
  await expect(page.getByText(opened(page).body)).toHaveCount(0);
});

When("条件名と表示中の投稿者を候補から選んで論理式を検索する", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const author = await page.getByRole("article").first().locator("b").innerText();
  const term = await displayedTerm(page);
  const input = searchBar(page);
  await input.fill("fr");
  await expect(candidateList(page).getByRole("option").filter({ hasText: "from:" })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("from:");
  await input.fill(`from:${author.split(/\s/)[0]}`);
  await expect(candidateList(page).getByRole("option").filter({ hasText: author })).toBeVisible();
  await input.press("Enter");
  const selected = /\s/.test(author) ? `from:${JSON.stringify(author)} ` : `from:${author} `;
  await expect(input).toHaveValue(selected);
  await input.pressSequentially(`${term} OR id:123`);
  await input.press("Escape");
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/search") && r.request().method() === "POST",
  );
  await input.press("Enter");
  const sent = (await response).request().postDataJSON();
  expect(sent.condition).toEqual({
    type: "or",
    clauses: [
      {
        type: "and",
        clauses: [
          { type: "author", value: author },
          { type: "text", value: term },
        ],
      },
      { type: "messageId", value: "123" },
    ],
  });
  openedHits.set(page, { term, body: term, scrollTop: 0 });
});
Then("条件式が検索APIへ渡り、一致した投稿から会話へ移って戻れる", async ({ page }) => {
  const target = hit(page, opened(page).term);
  await expect(target).toBeVisible();
  await target.click();
  await expect(highlighted(page)).toContainText(opened(page).term);
  await backToResults(page).click();
  await expect(target).toBeFocused();
});

const heldAround = new WeakMap<Page, () => void>();
When("投稿位置の応答を保留して検索結果から会話を開く", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, term);
  await expect(hit(page, term)).toHaveCount(1);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  heldAround.set(page, release);
  await page.route("**/messages?around=*", async (route) => {
    await gate;
    await route.continue();
  });
  openedHits.set(page, { term, body: term, scrollTop: 0 });
  await hit(page, term).click();
});
Then("投稿の読み込み中と分かり、応答後に該当投稿が表示される", async ({ page }) => {
  try {
    await expect(page.getByRole("status").filter({ hasText: "投稿を読み込み中" })).toBeVisible();
  } finally {
    heldAround.get(page)?.();
  }
  await expect(highlighted(page)).toContainText(opened(page).term);
  await expect(backToResults(page)).toBeVisible();
});

When(
  "二つのサーバーに同名の投稿者が保存され、別チャンネルから範囲を指定して投稿者候補を開く",
  async ({ page, demo }) => {
    await signIn(demo);
    expect((await request(demo, "PUT", "guilds/1", { enabled: true })).status).toBe(200);
    expect((await request(demo, "PUT", "guilds/2", { enabled: true })).status).toBe(200);
    await fetchHistory(demo, "101", 1);
    await fetchHistory(demo, "201", 1);
    await open(page, () => page.reload());
    await choose(page, "お知らせ");
    const input = searchBar(page);
    await input.fill("雑談");
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: "CASる" })
      .first()
      .getByRole("button")
      .click();
    await input.fill("学祭準備室");
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: "サーバー全体" })
      .getByRole("button")
      .click();
    await input.fill("from:小林");
  },
);
Then("二つのサーバーの所属とID不明の案内を持つ候補が表示される", async ({ page }) => {
  const option = candidateList(page).getByRole("option").filter({ hasText: "小林 葵" });
  await expect(option).toHaveCount(1);
  await expect(option).toContainText("CASる");
  await expect(option).toContainText("学祭準備室");
  await expect(option).toContainText("ID不明");
});

When("二件の投稿を検索し一件を開いてから別の投稿を消去する", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await button(page, "模擬投稿を送る").click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, term);
  const target = hit(page, term).first();
  await expect(target).toBeVisible();
  await target.click();
  await expect(highlighted(page)).toHaveCount(1);
  const other = page.locator('article[data-highlighted="false"]').first();
  await other.getByRole("button", { name: "投稿を削除" }).click();
  await modal(page).getByRole("button", { name: "削除する", exact: true }).click();
  await expect(modal(page)).toHaveCount(0);
});
Then("開いた投稿の強調は残り、検索終了後は強調が解除される", async ({ page }) => {
  await expect(highlighted(page)).toHaveCount(1);
  await backToResults(page).click();
  await button(page, "検索を閉じる").click();
  await expect(highlighted(page)).toHaveCount(0);
});

When("不正なIDと日時を検索欄に入力してから有効なIDに直す", async ({ page }) => {
  const input = searchBar(page);
  let requests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/search") && request.method() === "POST") requests++;
  });
  await input.fill("id:abc");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await input.press("Enter");
  expect(requests).toBe(0);
  await input.fill("after:abc");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await input.press("Enter");
  expect(requests).toBe(0);
  await input.fill("id:123");
  await expect(input).toHaveAttribute("aria-invalid", "false");
  const sent = page.waitForRequest(
    (request) => request.url().endsWith("/api/search") && request.method() === "POST",
  );
  await input.press("Enter");
  await sent;
});
Then("誤りは送信前に案内され、訂正後は候補がなくてもEnterで検索できる", async ({ page }) => {
  await expect(searchResults(page)).toBeVisible();
});

const heldSearch = new WeakMap<Page, { release: () => void; term: string }>();
When(
  "投稿位置と新しい検索の応答を保留し、投稿を消去してから投稿位置の404を届ける",
  async ({ page, demo }) => {
    await signIn(demo);
    await sendPost(page, "議事録");
    await waitForSearchIndex(demo);
    const term = await displayedTerm(page);
    await search(page, term);
    const target = hit(page, term);
    await expect(target).toHaveCount(1);
    let aroundRelease = () => {},
      searchRelease = () => {},
      aroundArrived = () => {},
      searchArrived = () => {};
    const aroundGate = new Promise<void>((resolve) => {
      aroundRelease = resolve;
    });
    const searchGate = new Promise<void>((resolve) => {
      searchRelease = resolve;
    });
    const aroundReady = new Promise<void>((resolve) => {
      aroundArrived = resolve;
    });
    const searchReady = new Promise<void>((resolve) => {
      searchArrived = resolve;
    });
    let messageId = "";
    await page.route("**/messages?around=*", async (route) => {
      messageId = new URL(route.request().url()).searchParams.get("around") ?? "";
      aroundArrived();
      await aroundGate;
      await route.continue();
    });
    await target.click();
    await aroundReady;
    await page.route("**/api/search", async (route) => {
      const response = await route.fetch();
      searchArrived();
      await searchGate;
      await route.fulfill({ response });
    });
    const input = searchBar(page);
    await input.fill(term);
    await input.press("Escape");
    await input.press("Enter");
    await searchReady;
    const response = await request(demo, "DELETE", `guilds/1/channels/111/messages/${messageId}`);
    expect(response.status).toBe(200);
    const missing = page.waitForResponse(
      (r) => r.url().includes("messages?around=") && r.status() === 404,
    );
    const refreshed = page.waitForRequest((r) =>
      r.url().endsWith("/guilds/1/channels/111/messages"),
    );
    aroundRelease();
    await missing;
    expect((await (await refreshed).response())?.status()).toBe(200);
    await expect(page.locator(`[data-message-id="${messageId}"]`)).toHaveCount(0);
    heldSearch.set(page, { release: searchRelease, term });
  },
);
Then("遅れた検索応答が届いても消去した投稿は一覧に現れない", async ({ page }) => {
  const held = heldSearch.get(page);
  if (!held) throw Error("検索応答が保留されていません");
  const completed = page.waitForResponse(
    (r) => r.url().endsWith("/api/search") && r.status() === 200,
  );
  held.release();
  await completed;
  await expect(searchResults(page)).toContainText("該当する投稿はありません");
  await expect(searchResults(page)).not.toContainText(held.term);
});

Given("検索索引に前の試験の投稿が残っていない", async ({ demo }) => {
  const body = demo.env.compose(
    "exec",
    "-T",
    "search",
    "curl",
    "-fsS",
    "http://localhost:9200/_cat/indices?format=json&h=index",
  );
  const indexes = JSON.parse(body) as { index: string }[];
  for (const { index } of indexes.filter((item) => item.index.startsWith("posts-"))) {
    if (!/^[a-z0-9-]+$/.test(index)) throw Error("検証用索引名が不正です");
    await expect
      .poll(
        () => {
          const response = JSON.parse(
            demo.env.compose(
              "exec",
              "-T",
              "search",
              "curl",
              "-sS",
              `http://localhost:9200/${index}/_count`,
            ),
          ) as { count?: number };
          return response.count;
        },
        { timeout: 30_000 },
      )
      .toBe(0);
  }
});

When("議事録と配下のスレッドを検索し、スレッドの投稿を開く", async ({ page, demo }) => {
  await signIn(demo);
  expect((await request(demo, "PUT", "guilds/1", { enabled: true })).status).toBe(200);
  await fetchHistory(demo, "111", 1);
  await fetchHistory(demo, "112", 1);
  await waitForSearchIndex(demo);
  await open(page, () => page.reload());
  await choose(page, "議事録");
  await expect(page.getByRole("article")).toHaveCount(1);
  const term = await displayedTerm(page);
  await search(page, term);
  const target = searchResults(page)
    .getByRole("button")
    .filter({ hasText: "春の展示会" })
    .filter({ hasText: term })
    .first();
  await expect(target).toBeVisible();
  await target.click();
  await expect(highlighted(page)).toBeVisible();
});
Then("戻った結果の検索範囲は議事録のままである", async ({ page }) => {
  await backToResults(page).click();
  await expect(searchScope(page)).toContainText("議事録");
  await expect(searchScope(page)).not.toContainText("春の展示会");
});

When("二つのサーバーを範囲に加えて別サーバーのスレッドの投稿を開く", async ({ page, demo }) => {
  await signIn(demo);
  for (const id of ["1", "2"])
    expect((await request(demo, "PUT", `guilds/${id}`, { enabled: true })).status).toBe(200);
  await fetchHistory(demo, "111", 1);
  await fetchHistory(demo, "212", 1);
  await waitForSearchIndex(demo);
  await open(page, () => page.reload());
  await choose(page, "議事録");
  await expect(page.getByRole("article")).toHaveCount(1);
  const term = await displayedTerm(page);
  const input = searchBar(page);
  await input.fill("学祭準備室");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "サーバー全体" })
    .getByRole("button")
    .click();
  await search(page, term);
  const target = hit(page, term)
    .filter({ hasText: "学祭準備室" })
    .filter({ hasText: "春の展示会" });
  await expect(target).toHaveCount(1);
  const body = await target.innerText();
  openedHits.set(page, { term, body, scrollTop: 0 });
  await target.click();
  await expect(highlighted(page)).toBeVisible();
});
Then("元の検索範囲と選んだ投稿を復元する", async ({ page }) => {
  await backToResults(page).click();
  await expect(searchScope(page)).toContainText("CASる");
  await expect(searchScope(page)).toContainText("議事録");
  await expect(searchScope(page)).toContainText("学祭準備室");
  await expect(
    searchResults(page)
      .getByRole("button")
      .filter({ hasText: "学祭準備室" })
      .filter({ hasText: "春の展示会" }),
  ).toBeFocused();
});

When("0件で反映待ちの検索と、続きがある空ページを順に受け取る", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/search", async (route) => {
    calls++;
    const body =
      calls === 1
        ? { ok: true, hits: [], nextCursor: null, indexPending: true }
        : calls === 2
          ? { ok: true, hits: [], nextCursor: "synthetic-next", indexPending: false }
          : { ok: true, hits: [], nextCursor: null, indexPending: false };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
  await search(page, "検証");
  await expect(searchResults(page)).toContainText("検索への反映を待っている投稿があります");
  await expect(searchResults(page).getByRole("heading", { name: /検索結果/ })).toHaveText(
    /^検索結果\s*0件を表示$/,
  );
  await expect(searchResults(page)).not.toContainText("該当する投稿はありません");
  await search(page, "検証");
});
Then("それぞれ反映待ちと続きを示し、最後まで取得したときだけ該当なしを示す", async ({ page }) => {
  await expect(button(page, "続きを読み込む")).toBeVisible();
  await expect(searchResults(page)).not.toContainText("該当する投稿はありません");
  await button(page, "続きを読み込む").click();
  await expect(searchResults(page)).toContainText("該当する投稿はありません");
});

When("保存投稿に一致する正規表現を検索欄へ入力して検索する", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  const input = searchBar(page);
  await input.fill(`regex:${JSON.stringify(`${term}.*`)}`);
  await input.press("Escape");
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/search") && r.request().method() === "POST",
  );
  await input.press("Enter");
  expect((await response).request().postDataJSON().condition).toEqual({
    type: "regex",
    value: `${term}.*`,
  });
  openedHits.set(page, { term, body: term, scrollTop: 0 });
});
Then("正規表現がAPIへ渡り、投稿から会話へ往復できる", async ({ page }) => {
  const target = hit(page, opened(page).term);
  await expect(target).toBeVisible();
  await target.click();
  await expect(highlighted(page)).toContainText(opened(page).term);
  await backToResults(page).click();
  await expect(target).toBeFocused();
});
When("不正な正規表現を入力する", async ({ page }) => {
  await searchBar(page).fill('regex:"["');
});
Then("正規表現の構文の誤りを検索前に案内する", async ({ page }) => {
  await expect(page.getByText("正規表現の構文が不正です")).toBeVisible();
});

When("履歴を含めスレッドを除いて検索し会話を開いて戻る", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, `${term} history:true threads:false`);
  const target = hit(page, term);
  await expect(target).toHaveCount(1);
  await target.click();
  await expect(highlighted(page)).toContainText(term);
  await searchBar(page).fill("id:abc");
  await expect(page.getByText("メッセージIDが不正です")).toBeVisible();
  await backToResults(page).click();
  await expect(page.getByText("メッセージIDが不正です")).toHaveCount(0);
  openedHits.set(page, { term, body: term, scrollTop: 0 });
});
Then("履歴を除きスレッドを含む設定で検索し直せる", async ({ page }) => {
  const input = searchBar(page);
  await input.fill(`${opened(page).term} history:false threads:true`);
  await input.press("Escape");
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/search") && r.request().method() === "POST",
  );
  await input.press("Enter");
  const body = (await response).request().postDataJSON();
  expect(body.includeHistory).toBe(false);
  expect(body.scope.includeThreads).toBe(true);
});
When("括弧や引用符を含む投稿者候補を検索欄から選ぶ", async ({ page }) => {
  await page.route("**/api/search/authors", async (route) => {
    await route.fulfill({
      json: {
        authors: [
          { name: "A(B)", guildIds: ["1"] },
          { name: 'A"B', guildIds: ["1"] },
        ],
      },
    });
  });
  const input = searchBar(page);
  for (const author of ["A(B)", 'A"B']) {
    await input.fill("from:");
    await expect(page.getByText("検索する条件を入力してください。", { exact: true })).toHaveCount(
      0,
    );
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: author })
      .getByRole("button")
      .click();
    await expect(input).toHaveValue(`from:${JSON.stringify(author)} `);
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/api/search") && r.method() === "POST",
    );
    await input.press("Enter");
    expect((await sent).postDataJSON().condition).toEqual({ type: "author", value: author });
  }
});
Then("投稿者名そのものが検索条件になり、訂正後のエラーが消える", async ({ page }) => {
  await expect(searchBar(page)).toHaveAttribute("aria-invalid", "false");
});

When("編集済み投稿と時間切れ、接続障害を順に検索結果で受け取る", async ({ page }) => {
  let count = 0;
  await page.route("**/api/search", async (route) => {
    count++;
    if (count === 1) {
      await route.fulfill({
        json: {
          ok: true,
          hits: [
            {
              id: "123",
              guildId: "1",
              channelId: "111",
              author: "合成",
              content: "編集した投稿",
              createdAt: "2026-01-01T00:00:00Z",
              edited: true,
              deletedAt: null,
            },
          ],
          nextCursor: null,
          indexPending: false,
        },
      });
    } else if (count === 2) {
      await route.fulfill({ status: 504, json: { ok: false, code: "timeout" } });
    } else {
      await route.fulfill({ status: 503, json: { ok: false, code: "unavailable" } });
    }
  });
  await search(page, "編集した投稿");
  await expect(hit(page, "編集した投稿")).toContainText("編集済み");
  await search(page, "時間切れ");
  await expect(searchResults(page)).toContainText("検索が時間切れになりました");
  await search(page, "接続障害");
});
Then("編集済みの表示とそれぞれ異なる障害理由が分かる", async ({ page }) => {
  await expect(searchResults(page)).toContainText("検索サービスに接続できません");
});

When("検索欄のエラーを出して消し、範囲を外して会話を開く", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const input = searchBar(page);
  const before = await input.boundingBox();
  await input.fill("id:abc");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const after = await input.boundingBox();
  expect(after?.y).toBe(before?.y);
  await input.fill(await displayedTerm(page));
  await expect(input).toHaveAttribute("aria-invalid", "false");
  const scope = page.getByRole("region", { name: "検索範囲" });
  const initialHeight = await scope.evaluate((el) => el.getBoundingClientRect().height);
  await page.addStyleTag({
    content: '.search-scope-chip[data-leaving="true"] { animation-play-state: paused !important; }',
  });
  const remove = scope.getByRole("button").first();
  await remove.click();
  const leaving = scope.locator('[data-leaving="true"]');
  await expect(leaving).toHaveCount(1);
  await expect(leaving).toHaveAttribute("inert", "");
  await expect
    .poll(() =>
      leaving.evaluate((el) =>
        el
          .getAnimations()
          .some((a) => a instanceof CSSAnimation && a.animationName === "search-scope-out"),
      ),
    )
    .toBe(true);
  await leaving.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName === "search-scope-out");
    if (!animation) throw Error("範囲の退場アニメーションがありません");
    animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
    animation.finish();
  });
  await expect
    .poll(() => scope.evaluate((el) => el.getBoundingClientRect().height))
    .toBe(initialHeight);
  await expect(leaving).toHaveCount(0);
});
Then("入力位置が飛ばず、範囲と戻る導線が途中も滑らかに切り替わる", async ({ page }) => {
  const back = page.locator(".search-return");
  await expect(back).toHaveCount(1);
  expect(await back.evaluate((el) => getComputedStyle(el).transitionProperty)).toContain(
    "grid-template-rows",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expectReducedMotion(back);
});

When(
  "投稿の会話を開き、戻る導線のアニメーション途中を確認して範囲を外す",
  async ({ page, demo }) => {
    await sendPost(page, "議事録");
    await waitForSearchIndex(demo);
    const term = await displayedTerm(page);
    await search(page, term);
    await page.addStyleTag({ content: ".search-return { transition-duration: 100s !important; }" });
    await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>(".search-return");
      if (!element) throw Error("戻る導線がありません");
      const state = window as unknown as { returnMotion?: { middle: number; end: number } };
      new MutationObserver(() => {
        if (element.dataset.visible !== "true") return;
        requestAnimationFrame(() => {
          const animations = element.getAnimations();
          const animation = animations.find(
            (a) => a instanceof CSSTransition && a.transitionProperty === "grid-template-rows",
          );
          if (!animation) return;
          animation.pause();
          const duration = Number(animation.effect?.getTiming().duration);
          animation.currentTime = duration / 2;
          const middle = element.getBoundingClientRect().height;
          animation.finish();
          for (const other of animations) if (other !== animation) other.finish();
          const end = element.getBoundingClientRect().height;
          state.returnMotion = { middle, end };
        });
      }).observe(element, { attributes: true, attributeFilter: ["data-visible"] });
    });
    await hit(page, term).click();
    await expect(highlighted(page)).toContainText(term);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { returnMotion?: { middle: number; end: number } })
              .returnMotion ?? null,
        ),
      )
      .not.toBeNull();
    const motion = await page.evaluate(
      () => (window as unknown as { returnMotion: { middle: number; end: number } }).returnMotion,
    );
    expect(motion.middle).toBeGreaterThan(0);
    expect(motion.middle).toBeLessThan(motion.end);
    await page.getByRole("region", { name: "検索範囲" }).getByRole("button").first().click();
  },
);
Then("戻る導線が滑らかに現れ、入力欄へフォーカスが戻る", async ({ page }) => {
  await expect(searchBar(page)).toBeFocused();
});

When("検索結果から会話を開き、別の投稿者候補を開いてから戻る", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  const original = `${term} history:true threads:false`;
  await search(page, original);
  await hit(page, term).click();
  await expect(highlighted(page)).toContainText(term);
  await page.route("**/api/search/authors", (route) =>
    route.fulfill({ json: { authors: [{ name: "A(B)", guildIds: ["1"] }] } }),
  );
  await searchBar(page).fill("from:");
  await expect(candidateList(page).getByRole("option").filter({ hasText: "A(B)" })).toBeVisible();
  await backToResults(page).click();
  openedHits.set(page, { term: original, body: term, scrollTop: 0 });
});
Then("候補が閉じて元の履歴とスレッドの条件が保たれる", async ({ page }) => {
  await expect(candidateList(page)).toHaveCount(0);
  await expect(searchBar(page)).toHaveValue(opened(page).term);
  await searchBar(page).press("Enter");
  await expect(searchBar(page)).toHaveValue(opened(page).term);
});
When("二つの検索範囲を選び、先頭の退場を停止して中間状態を確認する", async ({ page }) => {
  const input = searchBar(page);
  await input.fill("お知らせ");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  const scope = page.getByRole("region", { name: "検索範囲" });
  const buttons = scope.getByRole("button");
  await expect(buttons).toHaveCount(2);
  await page.addStyleTag({
    content: '.search-scope-chip[data-leaving="true"] { animation-play-state: paused !important; }',
  });
  const x = await buttons.nth(1).evaluate((el) => el.getBoundingClientRect().x);
  await buttons.first().click();
  const leaving = scope.locator('[data-leaving="true"]');
  await expect(leaving).toHaveCount(1);
  const remaining = scope.getByRole("button");
  expect(await remaining.evaluate((el) => el.getBoundingClientRect().x)).toBe(x);
  const values = await leaving.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName === "search-scope-out");
    if (!animation) throw Error("範囲の退場アニメーションがありません");
    const other = el.parentElement?.querySelector<HTMLElement>('[data-leaving="false"]');
    if (!other) throw Error("残る範囲がありません");
    animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
    const middle = other.getBoundingClientRect().x;
    animation.finish();
    return { middle };
  });
  await expect(leaving).toHaveCount(0);
  const end = await remaining.evaluate((el) => el.getBoundingClientRect().x);
  expect(values.middle).toBeLessThan(x);
  expect(values.middle).toBeGreaterThan(end);
});
Then("残る範囲は先頭の退場に合わせて動き、連続再追加でも重複しない", async ({ page }) => {
  const input = searchBar(page);
  const scope = page.getByRole("region", { name: "検索範囲" });
  await input.fill("議事録");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  await scope.getByRole("button").filter({ hasText: "議事録" }).click();
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(1);
  await input.fill("議事録");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  await scope.getByRole("button").filter({ hasText: "議事録" }).click();
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(1);
});

When("三つの検索範囲から二つを連続して外し、先頭の退場だけ完了する", async ({ page }) => {
  const input = searchBar(page);
  for (const name of ["お知らせ", "議事録"]) {
    await input.fill(name);
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: "CASる" })
      .first()
      .getByRole("button")
      .click();
  }
  const scope = page.getByRole("region", { name: "検索範囲" });
  await expect(scope.getByRole("button")).toHaveCount(3);
  await page.addStyleTag({
    content: '.search-scope-chip[data-leaving="true"] { animation-play-state: paused !important; }',
  });
  await scope.getByRole("button").first().click();
  await scope.getByRole("button").first().click();
  const chips = scope.locator(".search-scope-chip");
  await expect(chips).toHaveCount(3);
  const before = await chips.evaluateAll((nodes) =>
    nodes.map((el) => ({ text: el.textContent, x: el.getBoundingClientRect().x })),
  );
  await chips.first().evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName === "search-scope-out");
    if (!animation) throw Error("退場アニメーションがありません");
    animation.finish();
  });
  await expect(chips).toHaveCount(2);
  const after = await chips.evaluateAll((nodes) =>
    nodes.map((el) => ({ text: el.textContent, x: el.getBoundingClientRect().x })),
  );
  expect(after.map((item) => item.text)).toEqual(before.slice(1).map((item) => item.text));
  expect(after[1]?.x).toBeCloseTo(
    (before[2]?.x ?? 0) - ((before[1]?.x ?? 0) - (before[0]?.x ?? 0)),
    0,
  );
});
Then("残る退場範囲と有効な範囲の順序と位置が保たれる", async ({ page }) => {
  const scope = page.getByRole("region", { name: "検索範囲" });
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(1);
  await expect(scope.getByRole("button")).toHaveCount(1);
});
When("検索中の会話で別の範囲を外して再追加し、結果へ戻る", async ({ page, demo }) => {
  await sendPost(page, "議事録");
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, term);
  await hit(page, term).click();
  await expect(highlighted(page)).toContainText(term);
  const input = searchBar(page);
  const scope = page.getByRole("region", { name: "検索範囲" });
  await input.fill("お知らせ");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  await page.addStyleTag({
    content: '.search-scope-chip[data-leaving="true"] { animation-play-state: paused !important; }',
  });
  await scope.getByRole("button").filter({ hasText: "お知らせ" }).click();
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(1);
  await input.fill("お知らせ");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  await backToResults(page).click();
});
Then("保存した検索範囲だけが表示され古い残像は現れない", async ({ page }) => {
  const scope = page.getByRole("region", { name: "検索範囲" });
  await expect(scope.getByRole("button")).toHaveCount(1);
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(0);
  await expect(scope).not.toContainText("お知らせ");
});

When("三つの範囲の先頭を退場途中で再追加する", async ({ page }) => {
  const input = searchBar(page);
  for (const name of ["お知らせ", "議事録"]) {
    await input.fill(name);
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: "CASる" })
      .first()
      .getByRole("button")
      .click();
  }
  const scope = page.getByRole("region", { name: "検索範囲" });
  await expect(scope.getByRole("button")).toHaveCount(3);
  await page.addStyleTag({
    content:
      '.search-scope-chip[data-leaving="true"], .search-scope-chip[data-returning="true"] { animation-play-state: paused !important; }',
  });
  await scope.getByRole("button").first().click();
  const leaving = scope.locator('[data-leaving="true"]');
  await expect(leaving).toHaveCount(1);
  await leaving.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName === "search-scope-out");
    if (!animation) throw Error("退場アニメーションがありません");
    animation.currentTime = Number(animation.effect?.getTiming().duration) / 2;
  });
  const positions = await scope
    .getByRole("button")
    .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().x));
  await input.fill("雑談");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  const returning = scope.locator('[data-returning="true"]');
  const after = await scope
    .getByRole("button")
    .filter({ hasNotText: "雑談" })
    .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().x));
  expect(after).toEqual(positions);
  await expect(returning).toHaveCount(1);
});
Then("残る範囲はその位置から滑らかに戻る", async ({ page }) => {
  const returning = page.locator('.search-scope-chip[data-returning="true"]');
  const animation = await returning.evaluate((el) =>
    el
      .getAnimations()
      .some((a) => a instanceof CSSAnimation && a.animationName === "search-scope-return"),
  );
  expect(animation).toBe(true);
});
When("範囲を退場途中で検索を閉じ、別の場所と元の場所を順に開く", async ({ page }) => {
  const input = searchBar(page);
  await input.fill("お知らせ");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  await search(page, "展示");
  await page.addStyleTag({
    content: '.search-scope-chip[data-leaving="true"] { animation-play-state: paused !important; }',
  });
  const scope = page.getByRole("region", { name: "検索範囲" });
  await scope.getByRole("button").filter({ hasText: "お知らせ" }).click();
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(1);
  await button(page, "検索を閉じる").click();
  await choose(page, "お知らせ");
  await choose(page, "雑談");
});
Then("閉じる前の退場範囲は再び現れない", async ({ page }) => {
  const scope = page.getByRole("region", { name: "検索範囲" });
  await expect(scope.locator('[data-leaving="true"]')).toHaveCount(0);
  await expect(scope).not.toContainText("お知らせ");
});

const delayedScopeSearch = new WeakMap<Page, () => void>();
When("範囲の退場中に検索し、応答前に退場完了と再追加を行う", async ({ page }) => {
  const input = searchBar(page);
  const scope = page.getByRole("region", { name: "検索範囲" });
  for (const name of ["お知らせ", "議事録"]) {
    await input.fill(name);
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: "CASる" })
      .first()
      .getByRole("button")
      .click();
  }
  await page.addStyleTag({
    content: '.search-scope-chip[data-leaving="true"] { animation-play-state: paused !important; }',
  });
  await scope.getByRole("button").first().click();
  const leaving = scope.locator('[data-leaving="true"]');
  await expect(leaving).toHaveCount(1);
  let release = () => {},
    arrived = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route(
    "**/api/search",
    async (route) => {
      arrived();
      await gate;
      await route.fulfill({ json: { ok: true, hits: [], nextCursor: null, indexPending: false } });
    },
    { times: 1 },
  );
  await input.fill("展示");
  await input.press("Escape");
  await input.press("Enter");
  await ready;
  await leaving.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((a) => a instanceof CSSAnimation && a.animationName === "search-scope-out");
    if (!animation) throw Error("退場アニメーションがありません");
    animation.finish();
  });
  await expect(leaving).toHaveCount(0);
  await input.fill("雑談");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  delayedScopeSearch.set(page, release);
});
Then("応答後も再追加後の範囲順と位置が保たれる", async ({ page }) => {
  const scope = page.getByRole("region", { name: "検索範囲" });
  const measure = () =>
    scope.getByRole("button").evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { text: node.textContent?.trim(), x: rect.x, width: rect.width };
      }),
    );
  const before = await measure();
  expect(before.map((item) => item.text)).toEqual([
    "CASる / お知らせ ×",
    "CASる / 議事録 ×",
    "CASる / 雑談 ×",
  ]);
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/search") && r.request().method() === "POST",
  );
  delayedScopeSearch.get(page)?.();
  await (await response).finished();
  await expect(
    searchResults(page).getByText("該当する投稿はありません。", { exact: true }),
  ).toBeVisible();
  expect(await measure()).toEqual(before);
});
When("範囲の復帰を完了し、もう一度復帰途中で削除する", async ({ page }) => {
  const input = searchBar(page);
  const scope = page.getByRole("region", { name: "検索範囲" });
  await input.fill("お知らせ");
  await candidateList(page)
    .getByRole("option")
    .filter({ hasText: "CASる" })
    .first()
    .getByRole("button")
    .click();
  await page.addStyleTag({
    content:
      ".search-scope-chip { animation-duration: 100s !important; animation-play-state: paused !important; }",
  });
  const remove = () => scope.getByRole("button").filter({ hasText: "雑談" }).click();
  const readd = async () => {
    await input.fill("雑談");
    await candidateList(page)
      .getByRole("option")
      .filter({ hasText: "CASる" })
      .first()
      .getByRole("button")
      .click();
  };
  const progress = async (selector: string, name: string, fraction: number, finish = false) => {
    await scope.locator(selector).evaluate(
      (el, data) => {
        const animation = el
          .getAnimations()
          .find((a) => a instanceof CSSAnimation && a.animationName === data.name);
        if (!animation) throw Error(`アニメーション ${data.name} がありません`);
        animation.currentTime = Number(animation.effect?.getTiming().duration) * data.fraction;
        if (data.finish) animation.finish();
      },
      { name, fraction, finish },
    );
  };
  await remove();
  await progress('[data-leaving="true"]', "search-scope-out", 0.5);
  await readd();
  await progress('[data-returning="true"]', "search-scope-return", 1, true);
  await expect(scope.locator('[data-returning="true"]')).toHaveCount(0);
  const active = scope.getByRole("button").filter({ hasText: "雑談" });
  expect
    .soft(Number(await active.evaluate((el) => getComputedStyle(el).opacity)))
    .toBeGreaterThan(0.99);
  await remove();
  await progress('[data-leaving="true"]', "search-scope-out", 0.5);
  await readd();
  await progress('[data-returning="true"]', "search-scope-return", 0.5);
  const before = await active.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      width: el.getBoundingClientRect().width,
      opacity: Number(s.opacity),
      margin: Number.parseFloat(s.marginRight),
      left: Number.parseFloat(s.paddingLeft),
    };
  });
  await remove();
  const after = await scope.locator('[data-leaving="true"]').evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      width: el.getBoundingClientRect().width,
      opacity: Number(s.opacity),
      margin: Number.parseFloat(s.marginRight),
      left: Number.parseFloat(s.paddingLeft),
    };
  });
  for (const key of ["width", "opacity", "margin", "left"] as const)
    expect.soft(after[key], key).toBeCloseTo(before[key], 1);
});
Then("完了時の透明度と再削除時のサイズや透明度が飛ばない", async ({ page }) => {
  await expect(
    page.getByRole("region", { name: "検索範囲" }).locator('[data-leaving="true"]'),
  ).toHaveCount(1);
});

When("検索欄の候補を開く", async ({ page }) => {
  await searchBar(page).fill("議事録");
  await expect(candidateList(page)).toBeVisible();
});
Then("検索ボタンは入力枠に揃い候補は入力枠の下にある", async ({ page }) => {
  const input = await page.locator(".search-panel .field-surface").boundingBox();
  const submit = await page.locator('.search-panel button[type="submit"]').boundingBox();
  const candidates = await candidateList(page).boundingBox();
  if (!input || !submit || !candidates) throw Error("検索欄の位置を取得できません");
  expect(Math.abs(input.y + input.height - (submit.y + submit.height))).toBeLessThanOrEqual(1);
  expect(candidates.y).toBeGreaterThanOrEqual(input.y + input.height);
});
async function prepareConversationSearch(page: Page, demo: Parameters<typeof signIn>[0]) {
  await signIn(demo);
  expect((await request(demo, "PUT", "guilds/1", { enabled: true })).status).toBe(200);
  await fetchHistory(demo, "101", 120);
  await open(page, () => page.reload());
  await choose(page, "雑談");
  await expect(page.getByRole("article")).toHaveCount(100);
  await waitForSearchIndex(demo);
  const term = await displayedTerm(page);
  await search(page, term);
  await expect(hit(page, term).first()).toBeVisible();
  return term;
}
async function openExpandingConversation(page: Page, demo: Parameters<typeof signIn>[0]) {
  const term = await prepareConversationSearch(page, demo);
  const conversation = page.locator(".conversation");
  await conversation.evaluate((el) => {
    el.getAnimations().forEach((animation) => {
      animation.finish();
    });
  });
  await page.addStyleTag({
    content: ".timeline .conversation { transition-duration: 100s !important; }",
  });
  await hit(page, term).nth(13).click();
  await expect(highlighted(page)).toHaveCount(1);
  await expect
    .poll(() =>
      conversation.evaluate((el) =>
        el
          .getAnimations()
          .some((a) => a instanceof CSSTransition && a.transitionProperty === "opacity"),
      ),
    )
    .toBe(true);
  return conversation;
}
When("多数の投稿を検索し会話の展開中に該当投稿を取得する", async ({ page, demo }) => {
  const conversation = await openExpandingConversation(page, demo);
  const bounds = await conversation.boundingBox();
  for (const fraction of [0.5, 0.75, 0.95]) {
    await conversation.evaluate((el, fraction) => {
      const animation = el
        .getAnimations()
        .find((a) => a instanceof CSSTransition && a.transitionProperty === "opacity");
      if (!animation) throw Error("会話の展開がありません");
      animation.pause();
      animation.currentTime = 100_000 * fraction;
    }, fraction);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await conversation.boundingBox()).toEqual(bounds);
    const position = await highlighted(page).evaluate((el) => {
      const target = el.getBoundingClientRect();
      const parent = el.closest(".conversation")?.getBoundingClientRect();
      if (!parent) throw Error("会話領域がありません");
      return {
        offset: Math.abs((target.top + target.bottom - parent.top - parent.bottom) / 2),
        visible: target.top >= parent.top && target.bottom <= parent.bottom,
      };
    });
    expect(position.visible).toBe(true);
    expect(position.offset).toBeLessThanOrEqual(2);
  }
  await conversation.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((a) => a instanceof CSSTransition && a.transitionProperty === "opacity");
    if (!animation) throw Error("会話の展開がありません");
    animation.finish();
  });
});
Then("展開完了後も該当投稿は会話領域の中央に表示される", async ({ page }) => {
  await expect
    .poll(() =>
      highlighted(page).evaluate((el) => {
        const target = el.getBoundingClientRect();
        const parent = el.closest(".conversation")?.getBoundingClientRect();
        if (!parent) throw Error("会話領域がありません");
        return Math.abs((target.top + target.bottom - parent.top - parent.bottom) / 2);
      }),
    )
    .toBeLessThanOrEqual(2);
});

const emptySearchRequests = new WeakMap<Page, { count: number }>();
When("空の検索欄で検索する", async ({ page }) => {
  const requests = { count: 0 };
  emptySearchRequests.set(page, requests);
  page.on("request", (request) => {
    if (request.url().endsWith("/api/search") && request.method() === "POST") requests.count++;
  });
  await searchBar(page).fill("");
  await button(page, "検索").click();
});
Then("検索条件の入力を案内しAPIへ送信しない", async ({ page }) => {
  await expect(page.getByText("検索する条件を入力してください。")).toBeVisible();
  expect(emptySearchRequests.get(page)?.count).toBe(0);
});
When("小文字の投稿者入力に対し大文字を含む候補が返る", async ({ page }) => {
  await page.route("**/api/search/authors", (route) =>
    route.fulfill({ json: { authors: [{ name: "Alice", guildIds: ["1"] }] } }),
  );
  await searchBar(page).fill("from:ali");
});
Then("返された投稿者候補を選択できる", async ({ page }) => {
  await expect(candidateList(page).getByRole("option").filter({ hasText: "Alice" })).toBeVisible({
    timeout: 5000,
  });
});

When("一覧の展開途中に新たな検索を実行する", async ({ page }) => {
  await expect(highlighted(page)).toHaveCount(1);
  await page.addStyleTag({ content: ".search-results { transition-duration: 100s !important; }" });
  await backToResults(page).click();
  const list = searchResults(page);
  await expect
    .poll(() =>
      list.evaluate((el) =>
        el
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSTransition && animation.transitionProperty === "opacity",
          ),
      ),
    )
    .toBe(true);
  await list.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("一覧の展開がありません");
    animation.pause();
    animation.currentTime = 50_000;
  });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await search(page, opened(page).term);
  await expect(hit(page, opened(page).term).first()).toBeVisible();
  await searchBar(page).focus();
  await list.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("一覧の展開がありません");
    animation.finish();
  });
});
Then("展開完了後も新しい検索の位置とフォーカスを保つ", async ({ page }) => {
  await expect.poll(() => searchResults(page).evaluate((el) => el.scrollTop)).toBe(0);
  await expect(searchBar(page)).toBeFocused();
});
const authorScopes = new WeakMap<Page, { includeThreads: boolean }>();
When("引用符内のスレッド指定に似た文字を含む投稿者条件を入力する", async ({ page }) => {
  await page.route("**/api/search/authors", (route) => {
    authorScopes.set(page, route.request().postDataJSON().scope);
    return route.fulfill({ json: { authors: [{ name: "Alice", guildIds: ["1"] }] } });
  });
  await searchBar(page).fill('file:"meeting threads:false notes" from:ali');
  await expect(candidateList(page).getByRole("option").filter({ hasText: "Alice" })).toBeVisible();
});
Then("候補のスレッド範囲は検索条件と一致する", async ({ page }) => {
  expect(authorScopes.get(page)?.includeThreads).toBe(true);
});

async function interruptReturn(page: Page, action: () => Promise<void>) {
  await expect(highlighted(page)).toHaveCount(1);
  await page.addStyleTag({ content: ".search-results { transition-duration: 100s !important; }" });
  await backToResults(page).click();
  const list = searchResults(page);
  await expect
    .poll(() =>
      list.evaluate((el) =>
        el
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSTransition && animation.transitionProperty === "opacity",
          ),
      ),
    )
    .toBe(true);
  await list.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("一覧の展開がありません");
    animation.pause();
    animation.currentTime = 50_000;
  });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await action();
  await list.evaluate(async (el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("一覧の展開がありません");
    const ended = new Promise<void>((resolve) => {
      el.addEventListener("transitionend", (event) => {
        if (
          event instanceof TransitionEvent &&
          event.target === el &&
          event.propertyName === "opacity"
        )
          resolve();
      });
    });
    animation.finish();
    await ended;
  });
}
When("一覧の展開途中に検索欄へ新しい語を入力する", async ({ page }) => {
  await interruptReturn(page, () => searchBar(page).fill("次の検索語"));
});
When("一覧の展開途中に検索欄を選ぶ", async ({ page }) => {
  await interruptReturn(page, () => searchBar(page).click());
});
Then("入力前も検索欄のフォーカスを保つ", async ({ page }) => {
  await expect(searchBar(page)).toBeFocused();
});
Then("展開完了後も入力欄のフォーカスを保つ", async ({ page }) => {
  await expect(searchBar(page)).toBeFocused();
  await expect(searchBar(page)).toHaveValue("次の検索語");
});
const oldAroundRequests = new WeakMap<Page, string[]>();
When("別の投稿を検索してチャンネルを往復する", async ({ page }) => {
  const oldId = await highlighted(page).getAttribute("data-message-id");
  if (!oldId) throw Error("以前の投稿IDがありません");
  await backToResults(page).click();
  const newId = await hit(page, opened(page).term).first().getAttribute("data-hit");
  if (!newId || newId === oldId) throw Error("別の投稿IDがありません");
  await search(page, `id:${newId}`);
  await expect(page.locator(`[data-hit="${newId}"]`)).toBeVisible();
  const requests: string[] = [];
  oldAroundRequests.set(page, requests);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.searchParams.get("around") === oldId) requests.push(request.url());
  });
  await choose(page, "議事録");
  await choose(page, "雑談");
  await expect(page.getByRole("article").first()).toBeVisible();
});
Then("以前の投稿の強調と位置指定は復活しない", async ({ page }) => {
  await expect(highlighted(page)).toHaveCount(0);
  expect(oldAroundRequests.get(page)).toEqual([]);
});

const interruptedFocus = new WeakMap<Page, string>();
const interruptedScroll = new WeakMap<Page, number>();
When("一覧の展開途中にTabで別の投稿へ移動する", async ({ page }) => {
  await interruptReturn(page, async () => {
    const before = await page.evaluate(() => document.activeElement?.getAttribute("data-hit"));
    if (!before) throw Error("復元された投稿にフォーカスがありません");
    await page.keyboard.press("Tab");
    const after = await page.evaluate(() => document.activeElement?.getAttribute("data-hit"));
    if (!after || after === before) throw Error("別の投稿にフォーカスを移せません");
    interruptedFocus.set(page, after);
  });
});
Then("展開完了後も移動先の投稿にフォーカスが残る", async ({ page }) => {
  await expect(page.locator(`[data-hit="${interruptedFocus.get(page)}"]`)).toBeFocused();
});
When("一覧の展開途中にホイールでスクロールする", async ({ page }) => {
  await interruptReturn(page, async () => {
    const list = searchResults(page);
    const before = await list.evaluate((el) => el.scrollTop);
    await list.hover();
    await page.mouse.wheel(0, -300);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeLessThan(before);
    interruptedScroll.set(page, await list.evaluate((el) => el.scrollTop));
  });
});
Then("展開完了後も操作したスクロール位置を保つ", async ({ page }) => {
  await expect
    .poll(() => searchResults(page).evaluate((el) => el.scrollTop))
    .toBe(interruptedScroll.get(page));
});

const interruptedConversationScroll = new WeakMap<Page, number>();
When("会話の展開途中にホイールで以前の投稿へ移動する", async ({ page, demo }) => {
  const conversation = await openExpandingConversation(page, demo);
  await conversation.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("会話の展開がありません");
    animation.pause();
    animation.currentTime = 50_000;
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const before = await conversation.evaluate((el) => el.scrollTop);
  await conversation.hover();
  await page.mouse.wheel(0, -1000);
  await expect.poll(() => conversation.evaluate((el) => el.scrollTop)).toBeLessThan(before - 500);
  interruptedConversationScroll.set(page, await conversation.evaluate((el) => el.scrollTop));
  await conversation.evaluate(async (el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("会話の展開がありません");
    const ended = new Promise<void>((resolve) =>
      el.addEventListener("transitionend", (event) => {
        if (
          event instanceof TransitionEvent &&
          event.target === el &&
          event.propertyName === "opacity"
        )
          resolve();
      }),
    );
    animation.finish();
    await ended;
  });
});
Then("会話の展開完了後も操作した位置を保つ", async ({ page }) => {
  await expect
    .poll(() => page.locator(".conversation").evaluate((el) => el.scrollTop))
    .toBe(interruptedConversationScroll.get(page));
});

When("遅延取得中の空の会話領域を操作する", async ({ page, demo }) => {
  const term = await prepareConversationSearch(page, demo);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/messages?around=*", async (route) => {
    await gate;
    await route.continue();
  });
  await hit(page, term).nth(13).click();
  await expect(page.getByRole("status").filter({ hasText: "投稿を読み込み中" })).toBeVisible();
  const conversation = page.locator(".conversation");
  await expect(conversation.locator("article")).toHaveCount(0);
  await conversation.hover();
  await page.mouse.wheel(0, -500);
  await conversation.click({ position: { x: 10, y: 10 } });
  release();
});
Then("取得後の対象投稿は会話の中央に表示される", async ({ page }) => {
  await expect(highlighted(page)).toHaveCount(1);
  await expect
    .poll(() =>
      highlighted(page).evaluate((el) => {
        const target = el.getBoundingClientRect();
        const parent = el.closest(".conversation")?.getBoundingClientRect();
        if (!parent) throw Error("会話領域がありません");
        return Math.abs((target.top + target.bottom - parent.top - parent.bottom) / 2);
      }),
    )
    .toBeLessThanOrEqual(2);
});
const conversationFocus = new WeakMap<Page, string>();
When("会話の展開途中にTabで別の投稿へ移動する", async ({ page, demo }) => {
  const conversation = await openExpandingConversation(page, demo);
  await conversation.evaluate((el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("会話の展開がありません");
    animation.pause();
    animation.currentTime = 50_000;
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await conversation.locator("article").nth(50).locator("button").last().focus();
  await page.keyboard.press("Tab");
  const id = await page.evaluate(() =>
    document.activeElement?.closest("article")?.getAttribute("data-message-id"),
  );
  const old = await highlighted(page).getAttribute("data-message-id");
  if (!id || id === old) throw Error("別の投稿へTab移動できません");
  conversationFocus.set(page, id);
  await conversation.evaluate(async (el) => {
    const animation = el
      .getAnimations()
      .find((item) => item instanceof CSSTransition && item.transitionProperty === "opacity");
    if (!animation) throw Error("会話の展開がありません");
    const ended = new Promise<void>((resolve) =>
      el.addEventListener("transitionend", (event) => {
        if (
          event instanceof TransitionEvent &&
          event.target === el &&
          event.propertyName === "opacity"
        )
          resolve();
      }),
    );
    animation.finish();
    await ended;
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
});
Then("展開完了後もフォーカス先を会話内で見失わない", async ({ page }) => {
  const id = conversationFocus.get(page);
  expect(id).toBeTruthy();
  await expect
    .poll(() =>
      page.evaluate((expected) => {
        const active = document.activeElement;
        const article = active?.closest("article");
        const parent = active?.closest(".conversation")?.getBoundingClientRect();
        const bounds = active?.getBoundingClientRect();
        return (
          !!parent &&
          !!bounds &&
          article?.getAttribute("data-message-id") === expected &&
          bounds.top >= parent.top &&
          bounds.bottom <= parent.bottom
        );
      }, id),
    )
    .toBe(true);
});
