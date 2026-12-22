import { expect } from "@playwright/test";
import { type Guild, type Selection, searchScope } from "../../packages/scope/src/index.js";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

const pageSize = 2;
type Doc = {
  id: string;
  place: search.SearchPlace;
  at: number;
  content: string;
  past?: string;
};
type Failure = "timeout" | "unavailable" | "expired";
type State = ReturnType<typeof setup>;
const states = new WeakMap<object, State>();
const stateOf = (key: object) => {
  const state = states.get(key);
  if (!state) throw Error("前提が準備されていません");
  return state;
};
const failures: Record<string, Failure> = {
  時間切れ: "timeout",
  障害: "unavailable",
  期限切れ: "expired",
};

// Every guild has the same names. Only the IDs tell them apart.
const letters = ["A", "B", "C", "D"];
const kinds = { カテゴリ: "0", 雑談: "1", スレッド1: "2", スレッド2: "3" } as const;
const guildOf = (label: string) => String(letters.indexOf(label.charAt(0)) + 1);
function nodeOf(label: string) {
  const suffix = kinds[label.slice(1) as keyof typeof kinds];
  if (!suffix) throw Error(`不明な場所: ${label}`);
  return guildOf(label) + suffix;
}
const select = (label: string): Selection => ({
  guildId: guildOf(label),
  nodeId: label.length === 1 ? null : nodeOf(label),
});
function guild(id: string): Guild {
  const node = (
    suffix: string,
    kind: "category" | "channel" | "thread",
    parentId: string | null,
  ) => ({
    id: id + suffix,
    name: "雑談",
    kind,
    parentId,
    rule: "exclude" as const,
    accessible: false,
  });
  return {
    id,
    name: "合成サーバー",
    enabledSince: null,
    nodes: [
      node("0", "category", null),
      node("1", "channel", `${id}0`),
      node("2", "thread", `${id}1`),
      node("3", "thread", `${id}1`),
      node("4", "channel", null),
    ],
  };
}

function setup() {
  const guilds = letters.map((_, i) => guild(String(i + 1)));
  const index = new Map<string, Doc>();
  const archive = new Map<string, search.SearchPost>();
  const labels = new Map<string, string>();
  const snapshots = new Map<string, Doc[]>();
  const waiting = new Set<string>();
  let opened = 0;
  const state = {
    guilds,
    index,
    archive,
    labels,
    waiting,
    calls: 0,
    onOpened: (): unknown => undefined,
    failAt: undefined as { read: number; code: Failure } | undefined,
    firstPage: undefined as search.SearchPage | undefined,
    pages: [] as (search.SearchPage | search.SearchFailure)[],
    listed: undefined as
      | { started: boolean; ids: string[]; indexPending: boolean | undefined; error: unknown }
      | undefined,
    ports: undefined as unknown as search.SearchPorts,
    service: undefined as search.SearchService | undefined,
  };
  const reads = new Map<string, number>();
  let issued = 0;
  state.ports = {
    guilds: async () => guilds,
    pending: async () => waiting.size > 0,
    // Erased posts are absent. The order is left to the caller on purpose.
    posts: async (ids) =>
      [...ids]
        .reverse()
        .map((id) => archive.get(id))
        .filter((post) => post !== undefined),
    index: {
      async open() {
        state.calls++;
        if (state.failAt?.read === 0) throw new search.SearchError(state.failAt.code);
        const snapshot = `snapshot-${++opened}`;
        snapshots.set(snapshot, [...index.values()]);
        state.onOpened();
        return snapshot;
      },
      async read(snapshot, query, after, size) {
        state.calls++;
        const count = (reads.get(snapshot) ?? 0) + 1;
        reads.set(snapshot, count);
        if (state.failAt && count >= state.failAt.read)
          throw new search.SearchError(state.failAt.code);
        const docs = snapshots.get(snapshot);
        if (!docs) throw new search.SearchError("expired");
        const { condition, places, includeHistory } = query;
        if (condition.type !== "text") throw Error("合成の索引は本文だけを照合する");
        const matched = docs
          .filter((doc) =>
            [doc.content, includeHistory ? doc.past : undefined].some((version) =>
              version?.includes(condition.value),
            ),
          )
          .filter((doc) => places.some((p) => p.channelId === doc.place.channelId))
          .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
        const from = after
          ? matched.findIndex((doc) => doc.at === after[0] && doc.id === after[1]) + 1
          : 0;
        // Every answer names the snapshot to use next. The previous name stops working.
        const latest = `${snapshot}-${++issued}`;
        snapshots.delete(snapshot);
        snapshots.set(latest, docs);
        reads.set(latest, count);
        return {
          snapshot: latest,
          candidates: matched
            .slice(from, from + size)
            .map((doc) => ({ id: doc.id, position: [doc.at, doc.id] as const })),
        };
      },
      async close(snapshot) {
        snapshots.delete(snapshot);
      },
    },
  };
  return state;
}
// Created on first use, so a missing export fails the step under test.
function service(s: State) {
  s.service ??= search.createSearch(s.ports, { pageSize });
  return s.service;
}

function archivePost(s: State, id: string, label: string, minute: number, content: string) {
  const at = Date.UTC(2026, 4, 1, 9, minute);
  const place = { guildId: guildOf(label), channelId: nodeOf(label) };
  s.labels.set(id, label);
  s.archive.set(id, {
    id,
    ...place,
    author: "合成",
    content,
    createdAt: new Date(at),
    deletedAt: null,
    edited: false,
  });
  return { id, place, at, content };
}
function save(s: State, id: string, label: string, minute: number, content: string) {
  s.index.set(id, archivePost(s, id, label, minute, content));
}
// The job stays queued because the index still holds the old text.
function erase(s: State, id: string) {
  s.archive.delete(id);
  s.waiting.add(id);
}

const text = (value: string): search.SearchCondition => ({ type: "text", value });
const criteria = (
  roots: string[],
  value: string,
  includeThreads = true,
): search.SearchCriteria => ({
  scope: { selection: roots.map(select), includeThreads },
  condition: text(value),
});
const everywhere = (value: string) => criteria(letters, value);

async function follow(s: State, request: search.SearchCriteria, cursor: string | null = null) {
  let next = cursor;
  do {
    const page = await service(s).page(request, next);
    s.pages.push(page);
    if (!page.ok) return;
    if (page.nextCursor !== null) expect(page.nextCursor).not.toBe(next);
    next = page.nextCursor;
  } while (next !== null);
}
// The same places the page search resolves, as the ZIP export passes them.
async function list(s: State, places: search.SearchPlace[], value: string, includeHistory = false) {
  const ids: string[] = [];
  const result = await service(s).list({ places, condition: text(value), includeHistory });
  if (!result.ok) {
    s.listed = { started: false, ids, indexPending: undefined, error: result };
    return;
  }
  let error: unknown;
  try {
    for await (const id of result.ids) ids.push(id);
  } catch (reason) {
    error = reason;
  }
  s.listed = { started: true, ids, indexPending: result.indexPending, error };
}
const everyPlace = (s: State) =>
  s.guilds.flatMap((g) =>
    g.nodes.filter((n) => n.kind !== "category").map((n) => ({ guildId: g.id, channelId: n.id })),
  );
function shown(s: State) {
  return s.pages.flatMap((page) => {
    if (!page.ok) throw Error(`検索が失敗しました: ${page.code}`);
    expect(page.hits.length).toBeLessThanOrEqual(pageSize);
    return page.hits;
  });
}

Given(
  "サーバーA〜Dの同名の「雑談」とAの配下の2スレッドに「学祭」の投稿が1件ずつある",
  ({ search: key }) => {
    const s = setup();
    states.set(key, s);
    // Equal times and IDs of different lengths must not repeat or skip a post between pages.
    save(s, "9", "A雑談", 0, "学祭の集合場所");
    save(s, "10", "Aスレッド1", 0, "学祭の買い出し");
    save(s, "100", "Aスレッド2", 0, "学祭の当番");
    save(s, "11", "B雑談", 0, "学祭の企画");
    save(s, "8", "C雑談", 5, "学祭の予算");
    save(s, "1000000000000000001", "D雑談", 6, "学祭の写真");
    save(s, "12", "A雑談", 7, "会議の予定");
    save(s, "13", "Bスレッド1", 8, "会議の記録");
  },
);

When(
  "「{}」を選び「{word}」を最後のページまで検索する",
  async ({ search: key }, scope: string, value: string) => {
    const s = stateOf(key);
    const includeThreads = !scope.endsWith("(スレッドを除外)");
    const roots = scope.replace("(スレッドを除外)", "").split(",");
    const request = criteria(roots, value, includeThreads);
    await follow(s, request);
    const { places } = searchScope(s.guilds, roots.map(select), { includeThreads });
    await list(s, places, value);
  },
);
Then("「{}」が重複なくそろい、ZIP用の全件とも一致する", ({ search: key }, expected: string) => {
  const s = stateOf(key);
  const ids = shown(s).map((post) => post.id);
  expect(ids.map((id) => s.labels.get(id)).sort()).toEqual(expected.split(",").sort());
  expect(s.listed).toEqual({ started: true, ids, indexPending: false, error: undefined });
});

Given("「学祭」の1ページ目を開いている", async ({ search: key }) => {
  const s = stateOf(key);
  const page = await service(s).page(criteria(["A", "Bカテゴリ", "C", "D"], "学祭"));
  if (!page.ok) throw Error("1ページ目を開けません");
  expect(page.nextCursor).not.toBeNull();
  s.firstPage = page;
  s.pages.push(page);
});
When(
  "新しい「学祭」の投稿が索引に反映され、次のページにある投稿が管理者に消去される",
  ({ search: key }) => {
    const s = stateOf(key);
    save(s, "2000", "A雑談", 30, "学祭の追加連絡");
    save(s, "2001", "A雑談", 0, "学祭の遅れて届いた連絡");
    expect(shown(s).map((post) => post.id)).not.toContain("11");
    erase(s, "11");
  },
);
When("残りのページを最後まで開く", async ({ search: key }) => {
  const s = stateOf(key);
  const cursor = s.firstPage?.nextCursor ?? null;
  await follow(s, criteria(["A", "Bカテゴリ", "C", "D"], "学祭"), cursor);
});
Then(
  "消去した投稿と後から増えた投稿を除き、検索を始めた時点の投稿が1回ずつそろう",
  ({ search: key }) => {
    const ids = shown(stateOf(key)).map((post) => post.id);
    expect(ids.sort()).toEqual(["9", "10", "100", "8", "1000000000000000001"].sort());
  },
);

Given(
  "新しい順で先頭の1ページ分がすべて管理者に消去され、索引にはまだ残っている",
  ({ search: key }) => {
    const s = stateOf(key);
    erase(s, "1000000000000000001");
    erase(s, "8");
  },
);
When(
  "全サーバーから「{word}」を最後のページまで検索する",
  async ({ search: key }, value: string) => {
    const s = stateOf(key);
    await follow(s, everywhere(value));
    await list(s, everyPlace(s), value);
  },
);
Then(
  "1ページ目は空にならず、消去済みの投稿はどのページにもZIP用の全件にも含まれない",
  ({ search: key }) => {
    const s = stateOf(key);
    const ids = shown(s).map((post) => post.id);
    expect(s.pages[0]).toMatchObject({ ok: true, hits: [{}, {}] });
    expect([...ids].sort()).toEqual(["9", "10", "100", "11"].sort());
    expect(s.listed).toEqual({ started: true, ids, indexPending: true, error: undefined });
  },
);

Given("索引への反映を待つ間に「A雑談」の投稿が編集されている", ({ search: key }) => {
  const s = stateOf(key);
  const post = s.archive.get("9");
  if (!post) throw Error("対象の投稿がありません");
  s.archive.set("9", { ...post, content: "集合場所は体育館", edited: true });
  s.waiting.add("9");
});
Then("「A雑談」の投稿は編集後の本文と編集済みの状態で返る", ({ search: key }) => {
  const s = stateOf(key);
  expect(shown(s).find((post) => post.id === "9")).toEqual({
    id: "9",
    guildId: "1",
    channelId: "11",
    author: "合成",
    content: "集合場所は体育館",
    createdAt: new Date("2026-05-01T09:00:00.000Z"),
    deletedAt: null,
    edited: true,
  });
});

Given("索引への反映待ちが「{word}」である", ({ search: key }, pending: string) => {
  if (pending === "あり") stateOf(key).waiting.add("9999");
});
Then(
  "{int}件が見つかり、すべてのページとZIP用の全件で反映待ちが「{word}」と分かる",
  ({ search: key }, count: number, pending: string) => {
    const s = stateOf(key);
    const indexPending = pending === "あり";
    const ids = shown(s).map((post) => post.id);
    expect(ids).toHaveLength(count);
    for (const page of s.pages) expect(page).toMatchObject({ ok: true, indexPending });
    expect(s.listed).toEqual({ started: true, ids, indexPending, error: undefined });
  },
);

// Its place is on the second page, so a page that reads a newer index would show it.
const late = "5000";
When(
  "画面とZIPがそれぞれ「{word}」の検索を始めた直後に、反映待ちだった投稿が索引に入る",
  async ({ search: key }, value: string) => {
    const s = stateOf(key);
    const doc = archivePost(s, late, "A雑談", 0, "学祭の反映待ち");
    s.onOpened = () => {
      s.index.set(doc.id, doc);
      s.waiting.delete(doc.id);
    };
    const queue = () => {
      s.index.delete(doc.id);
      s.waiting.add(doc.id);
    };
    queue();
    await follow(s, everywhere(value));
    expect(s.index.has(doc.id)).toBe(true);
    queue();
    await list(s, everyPlace(s), value);
    expect(s.index.has(doc.id)).toBe(true);
    s.onOpened = () => undefined;
  },
);
Then(
  "画面の全ページとZIP用の全件のどちらにもその投稿は入らず、最後まで反映待ちが「あり」と分かる",
  ({ search: key }) => {
    const s = stateOf(key);
    const ids = shown(s).map((post) => post.id);
    expect([...ids].sort()).toEqual(["9", "10", "100", "11", "8", "1000000000000000001"].sort());
    for (const page of s.pages) expect(page).toMatchObject({ ok: true, indexPending: true });
    expect(s.listed).toEqual({ started: true, ids, indexPending: true, error: undefined });
  },
);
When("反映が終わってから「{word}」を検索し直す", async ({ search: key }, value: string) => {
  const s = stateOf(key);
  s.pages = [];
  await follow(s, everywhere(value));
  await list(s, everyPlace(s), value);
});
Then(
  "画面の全ページとZIP用の全件の両方にその投稿が入り、反映待ちは「なし」と分かる",
  ({ search: key }) => {
    const s = stateOf(key);
    const ids = shown(s).map((post) => post.id);
    expect(ids).toHaveLength(7);
    expect(ids).toContain(late);
    for (const page of s.pages) expect(page).toMatchObject({ ok: true, indexPending: false });
    expect(s.listed).toEqual({ started: true, ids, indexPending: false, error: undefined });
  },
);

Given("「A雑談」の投稿の過去の版だけに「花見」がある", ({ search: key }) => {
  const s = stateOf(key);
  const doc = s.index.get("9");
  if (!doc) throw Error("対象の投稿がありません");
  s.index.set("9", { ...doc, past: "花見の集合場所" });
});
When(
  "全サーバーから履歴を「{word}」で「{word}」を最後のページまで検索する",
  async ({ search: key }, history: string, value: string) => {
    const s = stateOf(key);
    const includeHistory = history === "含める";
    await follow(s, { ...everywhere(value), includeHistory });
    await list(s, everyPlace(s), value, includeHistory);
  },
);
Then(
  "画面の全ページとZIP用の全件に「{}」がそろい、本文は最新版で返る",
  ({ search: key }, label: string) => {
    const s = stateOf(key);
    const posts = shown(s);
    expect(posts.map((post) => [s.labels.get(post.id), post.content])).toEqual(
      label ? [[label, "学祭の集合場所"]] : [],
    );
    const ids = posts.map((post) => post.id);
    expect(s.listed).toEqual({ started: true, ids, indexPending: false, error: undefined });
  },
);

const moments = ["開始", "1ページ目", "次のページ"];
Given(
  /^検索の(開始|1ページ目|次のページ)で「(.+)」が起きる$/,
  ({ search: key }, moment: string, failure: string) => {
    const code = failures[failure];
    if (!code) throw Error(`不明な失敗: ${failure}`);
    stateOf(key).failAt = { read: moments.indexOf(moment), code };
  },
);
Then(
  /^画面の検索は「(.+)」で終わり、ZIP用の全件は(始まる前に失敗を返す|1件も渡さずに中断する|1ページ分を渡した後に中断する)$/,
  ({ search: key }, failure: string, notice: string) => {
    const s = stateOf(key);
    const outcome = { ok: false, code: failures[failure] };
    const firstPage = notice.startsWith("1ページ分") ? ["1000000000000000001", "8"] : [];
    expect(s.pages.at(-1)).toEqual(outcome);
    expect(s.pages).toHaveLength(firstPage.length ? 2 : 1);
    expect(s.listed?.ids).toEqual(firstPage);
    if (notice.startsWith("始まる前")) {
      expect(s.listed).toMatchObject({ started: false, error: outcome });
      return;
    }
    expect(s.listed?.started).toBe(true);
    expect(s.listed?.error).toBeInstanceOf(search.SearchError);
    expect(s.listed?.error).toMatchObject({ code: outcome.code });
  },
);

const invalid: Record<string, search.SearchCondition> = {
  本文が空: text("  "),
  // Each phrase is within its own limit. Only the sum is one character too long.
  本文と添付名の語句が合計で801文字: {
    type: "or",
    clauses: [
      ...Array.from({ length: 3 }, () => text("鬱".repeat(200))),
      { type: "attachmentName", value: "鬱".repeat(200) },
      text("鬱"),
    ],
  },
};
When("「{}」で画面とZIPからそれぞれ検索する", async ({ search: key }, name: string) => {
  const s = stateOf(key);
  const condition = invalid[name];
  if (!condition) throw Error(`不明な条件: ${name}`);
  s.pages.push(await service(s).page({ ...everywhere("学祭"), condition }));
  const query = { places: everyPlace(s), condition, includeHistory: false };
  s.pages.push((await service(s).list(query)) as search.SearchFailure);
});
Then(
  "どちらも条件全体への「{word}」と分かり、索引には問い合わせない",
  ({ search: key }, code: string) => {
    const s = stateOf(key);
    const issue = { code, path: "condition", message: expect.stringMatching(/\S/) };
    const refused = { ok: false, code: "invalid_condition", issues: [issue] };
    expect(s.pages).toEqual([refused, refused]);
    expect(s.calls).toBe(0);
  },
);

When("「{}」という検索を依頼する", async ({ search: key }, request: string) => {
  const s = stateOf(key);
  const valid = everywhere("学祭");
  let cursor: string | null = null;
  if (request.startsWith("別の条件")) {
    const page = await service(s).page(valid);
    if (!page.ok) throw Error("1ページ目を開けません");
    cursor = page.nextCursor;
    expect(cursor).not.toBeNull();
  }
  const requests: Record<string, search.SearchCriteria> = {
    範囲の選択なし: criteria([], "学祭"),
    不明な場所を含む範囲: {
      ...valid,
      scope: { selection: [select("A雑談"), { guildId: "1", nodeId: "99" }] },
    },
    別の条件で開いたページの続き: everywhere("会議"),
  };
  const target = requests[request];
  if (!target) throw Error(`不明な依頼: ${request}`);
  s.calls = 0;
  s.pages.push(await service(s).page(target, cursor));
});
Then("「{word}」と分かり、索引には問い合わせない", ({ search: key }, reason: string) => {
  const s = stateOf(key);
  const expected: Record<string, unknown> = {
    範囲が空: { ok: false, code: "invalid_scope", reason: "empty", unknown: [] },
    不明な場所: {
      ok: false,
      code: "invalid_scope",
      reason: "unknown",
      unknown: [{ guildId: "1", nodeId: "99" }],
    },
    続きが無効: { ok: false, code: "invalid_cursor" },
  };
  expect(expected[reason]).toBeDefined();
  expect(s.pages).toEqual([expected[reason]]);
  expect(s.calls).toBe(0);
});

When("選んだカテゴリに保存済みのチャンネルが移ってくる", ({ search: key }) => {
  const moved = stateOf(key).guilds[1]?.nodes.find((n) => n.id === "24");
  if (!moved) throw Error("移動するチャンネルがありません");
  moved.parentId = "20";
});
When("次のページを開く", async ({ search: key }) => {
  const s = stateOf(key);
  s.pages = [];
  s.pages.push(
    await service(s).page(
      criteria(["A", "Bカテゴリ", "C", "D"], "学祭"),
      s.firstPage?.nextCursor ?? null,
    ),
  );
});
Then("続きは返らず「{word}」と分かる", ({ search: key }, failure: string) => {
  expect(stateOf(key).pages).toEqual([{ ok: false, code: failures[failure] }]);
});

Given("「A雑談」の投稿がDiscordで削除されたがアーカイブに残っている", ({ search: key }) => {
  const s = stateOf(key);
  const post = s.archive.get("9");
  if (!post) throw Error("投稿がありません");
  s.archive.set("9", { ...post, deletedAt: new Date("2026-05-02T00:00:00Z") });
});
Then("削除された投稿は画面とZIPに含まれ削除日時が返る", ({ search: key }) => {
  const s = stateOf(key);
  expect(shown(s).find((post) => post.id === "9")?.deletedAt).toEqual(
    new Date("2026-05-02T00:00:00Z"),
  );
  expect(s.listed?.ids).toContain("9");
});

When("保存済みの階層が「{word}」になる", ({ search: key }, change: string) => {
  const s = stateOf(key);
  if (change === "不明") s.guilds.splice(0, 1);
  else if (change === "空")
    for (const guild of s.guilds)
      guild.nodes.splice(
        0,
        guild.nodes.length,
        ...guild.nodes.filter((n) => guild.id === "2" && n.id === "20"),
      );
  else throw Error("不明な変化です");
});
Given("サーバーAに12000件の保存済みチャンネルがある", ({ search: key }) => {
  const guild = stateOf(key).guilds[0];
  if (!guild) throw Error("サーバーがありません");
  guild.nodes.push(
    ...Array.from({ length: 12000 }, (_, i) => ({
      id: String(i + 1000),
      name: "合成",
      kind: "channel" as const,
      parentId: null,
      rule: "exclude" as const,
      accessible: false,
    })),
  );
});
When("全サーバーから「{word}」の最初のページを検索する", async ({ search: key }, value: string) => {
  const s = stateOf(key);
  const page = await service(s).page(everywhere(value));
  if (!page.ok) throw Error(page.code);
  s.firstPage = page;
});
Then("続き位置は2048文字未満で、同じ条件で次のページを開ける", async ({ search: key }) => {
  const s = stateOf(key);
  const cursor = s.firstPage?.nextCursor;
  expect(cursor).toBeTruthy();
  expect(cursor?.length).toBeLessThan(2048);
  expect((await service(s).page(everywhere("学祭"), cursor)).ok).toBe(true);
});
