import type { Channel, Guild } from "@casru/api-client";
import type { Place } from "@casru/backfill";
import { expect, it, vi } from "vitest";
import type { SearchHit, SearchNavigationModule, SearchOutcome } from "./types";

async function loadNavigation(): Promise<SearchNavigationModule> {
  const target = new URL("./navigation.ts", import.meta.url).href;
  let loaded: Partial<SearchNavigationModule> | undefined;
  try {
    loaded = (await import(/* @vite-ignore */ target)) as Partial<SearchNavigationModule>;
  } catch {
    loaded = undefined;
  }
  expect(
    loaded?.createSearchNavigation,
    "検索結果と会話の往復状態管理 (apps/web/src/features/search/navigation.ts) が未実装です",
  ).toBeTypeOf("function");
  return loaded as SearchNavigationModule;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function channel(
  id: string,
  name: string,
  kind: Channel["kind"],
  parentId: string | null,
  extra?: Partial<Channel>,
): Channel {
  return {
    id,
    name,
    kind,
    parentId,
    rule: "inherit",
    accessible: true,
    decision: "included",
    ...extra,
  };
}

const guilds: Guild[] = [
  {
    id: "1",
    name: "サーバーA",
    enabledSince: "2026-01-01T00:00:00.000Z",
    nodes: [
      channel("10", "運営", "category", null),
      channel("11", "雑談", "channel", "10"),
      channel("12", "ステージ班", "thread", "11"),
      channel("19", "孤立スレッド", "thread", "999", { removed: true, decision: "denied" }),
    ],
  },
  {
    id: "2",
    name: "サーバーB",
    enabledSince: null,
    nodes: [channel("21", "雑談", "channel", null, { rule: "exclude", decision: "excluded" })],
  },
];

it("範囲解決を委譲し、既定範囲・空範囲拒否・スレッド除外引継ぎを境界で守る", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi.fn().mockResolvedValue({
    status: "ok",
    hits: [],
    total: 0,
    nextCursor: null,
    indexLag: false,
  } satisfies SearchOutcome);
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });

  nav.updateDraft({ query: "学祭" });
  expect(await nav.submit()).toBe(true);
  expect(search.mock.calls[0]?.[0].places.map((p: Place) => `${p.guildId}/${p.channelId}`)).toEqual(
    ["1/11", "1/12"],
  );

  nav.updateDraft({ roots: [] });
  expect(await nav.submit()).toBe(false);
  expect(nav.snapshot().validationError).toMatch(/範囲|選択/);
  expect(search).toHaveBeenCalledTimes(1);

  nav.updateDraft({
    includeThreads: false,
    roots: [{ guildId: "1", nodeId: "11" }],
  });
  expect(await nav.submit()).toBe(true);
  expect(nav.snapshot().exportScope).toMatchObject({
    includeThreads: false,
    places: [{ guildId: "1", channelId: "11" }],
  });
});

it("候補の矢印循環移動と同一範囲の重複追加防止を確認する", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: vi.fn() },
  });

  nav.openCandidates("雑談");
  const count = nav.snapshot().candidates.items.length;
  expect(count).toBeGreaterThanOrEqual(2);
  nav.moveCandidate(-1);
  expect(nav.snapshot().candidates.activeIndex).toBe(count - 1);
  nav.moveCandidate(1);
  expect(nav.snapshot().candidates.activeIndex).toBe(0);

  nav.selectCandidate();
  const afterFirst = nav.snapshot().draft.roots ?? [];
  nav.openCandidates("雑談");
  nav.selectCandidate();
  expect(nav.snapshot().draft.roots).toEqual(afterFirst);
});

it("不正なメッセージIDは訂正案内付きで送信前に止め、正規表現の上限判定はゲートウェイへ委ねる", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi.fn().mockResolvedValue({
    status: "rejected",
    reason: "正規表現の上限を超えています",
  } satisfies SearchOutcome);
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });

  nav.updateDraft({ messageId: "not-a-snowflake" });
  expect(await nav.submit()).toBe(false);
  expect(nav.snapshot().validationError).toMatch(/ID|数字/);
  expect(search).not.toHaveBeenCalled();

  nav.updateDraft({ messageId: undefined, mode: "regex", query: "(a+)+" });
  expect(await nav.submit()).toBe(true);
  expect(search).toHaveBeenCalledTimes(1);
  expect(nav.snapshot().result).toEqual({
    kind: "rejected",
    message: "正規表現の上限を超えています",
  });
});

it("次ページ読み込みの重複排除と別検索割り込み時の古い応答破棄をPromise完了で確認する", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const hit1: SearchHit = {
    id: "7001",
    guildId: "1",
    channelId: "11",
    author: "司会",
    snippet: "1件目",
    createdAt: "2026-05-01T09:00:00.000Z",
    edited: false,
    deletedAt: null,
  };
  const hit2: SearchHit = {
    ...hit1,
    id: "7002",
    channelId: "12",
    snippet: "2件目",
  };
  const hit3: SearchHit = {
    ...hit1,
    id: "7003",
    snippet: "新しい検索の結果",
  };
  const delayedPage = deferred<SearchOutcome>();
  const search = vi
    .fn()
    .mockResolvedValueOnce({
      status: "ok",
      hits: [hit1],
      total: 2,
      nextCursor: "page-2",
      indexLag: false,
    } satisfies SearchOutcome)
    .mockResolvedValueOnce({
      status: "ok",
      hits: [hit1, hit2],
      total: 2,
      nextCursor: "page-3",
      indexLag: false,
    } satisfies SearchOutcome)
    .mockReturnValueOnce(delayedPage.promise)
    .mockResolvedValueOnce({
      status: "ok",
      hits: [hit3],
      total: 1,
      nextCursor: null,
      indexLag: false,
    } satisfies SearchOutcome);

  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "司会" });
  expect(await nav.submit()).toBe(true);
  expect(await nav.loadMore()).toBe(true);
  const loaded = nav.snapshot().result;
  expect(loaded.kind).toBe("ok");
  if (loaded.kind === "ok") {
    expect(loaded.hits.map((h) => h.id)).toEqual(["7001", "7002"]);
  }

  const stalePage = nav.loadMore();
  nav.updateDraft({ query: "別条件" });
  expect(await nav.submit()).toBe(true);
  delayedPage.resolve({
    status: "ok",
    hits: [{ ...hit1, id: "7004", snippet: "古い次ページ" }],
    total: 3,
    nextCursor: null,
    indexLag: false,
  });
  expect(await stalePage).toBe(false);
  const current = nav.snapshot().result;
  expect(current.kind).toBe("ok");
  if (current.kind === "ok") {
    expect(current.hits.map((h) => h.id)).toEqual(["7003"]);
  }
});

it("親欠落スレッドの所属ラベルを壊さず解決し、最後の1件消去でフォーカス先を検索バーへ戻す", async () => {
  const { createSearchNavigation, describePlace } = await loadNavigation();
  expect(describePlace(guilds, "1", "19")).toMatchObject({
    guildId: "1",
    guildName: "サーバーA",
    channelId: "19",
    channelName: "孤立スレッド",
    parentChannelName: null,
  });

  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: vi.fn().mockResolvedValue({
        status: "ok",
        hits: [
          {
            id: "8001",
            guildId: "1",
            channelId: "11",
            author: "司会",
            snippet: "最後の1件",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deletedAt: null,
          },
        ],
        total: 1,
        nextCursor: null,
        indexLag: false,
      } satisfies SearchOutcome),
    },
  });
  nav.updateDraft({ query: "最後" });
  expect(await nav.submit()).toBe(true);
  nav.openHit("8001", 80);
  nav.returnToResults();
  nav.removeMessage("8001");
  expect(nav.snapshot().focusedHitId).toBeNull();
  expect(nav.snapshot().highlighted).toBeNull();
});

it("検索結果を表示中に別の会話を選ぶと、検索結果を保持して会話へ移る", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [], nextCursor: null, indexLag: false }),
    },
  });
  nav.updateDraft({ query: "学祭" });
  await nav.submit();
  nav.setCurrentLocation("2", "21");
  expect(nav.snapshot()).toMatchObject({
    mode: "conversation",
    canReturn: true,
    draft: { query: "学祭" },
    result: { kind: "ok" },
  });
  expect(nav.returnToResults()).not.toBeNull();
});

it("検索欄で条件名と現在の会話の投稿者を候補から入力できる", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [], nextCursor: null, indexLag: false }),
    },
  });
  nav.openCandidates("学祭 fr");
  expect(nav.snapshot().candidates.items).toContainEqual(
    expect.objectContaining({ kind: "filter", label: "from:" }),
  );
  nav.selectCandidate();
  expect(nav.snapshot().draft.query).toBe("学祭 from:");
  nav.setAuthors(["佐藤", "鈴木"]);
  nav.openCandidates("学祭 from:佐");
  expect(nav.snapshot().candidates.items).toContainEqual(
    expect.objectContaining({ kind: "author", label: "佐藤" }),
  );
  nav.selectCandidate();
  expect(nav.snapshot().draft.query).toBe("学祭 from:佐藤 ");
});

it("サーバー全体を名前から候補として選べる", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi
    .fn()
    .mockResolvedValue({ status: "ok", hits: [], nextCursor: null, indexLag: false });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.openCandidates("サーバーB");
  expect(nav.snapshot().candidates.items).toContainEqual(
    expect.objectContaining({
      kind: "place",
      selection: { guildId: "2", nodeId: null },
      nodeKind: "guild",
    }),
  );
  nav.selectCandidate();
  nav.updateDraft({ query: nav.snapshot().draft.query + "学祭" });
  await nav.submit();
  expect(search.mock.calls[0]?.[0].places).toEqual([
    { guildId: "1", channelId: "11" },
    { guildId: "1", channelId: "12" },
    { guildId: "2", channelId: "21" },
  ]);
});

it("検索語の後で場所を追加しても、先に入力した条件を残す", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [], nextCursor: null, indexLag: false }),
    },
  });
  nav.openCandidates("学祭 雑談");
  nav.selectCandidate();
  expect(nav.snapshot().draft.query).toBe('学祭 in:"サーバーA/雑談" ');
  expect(nav.snapshot().draft.roots).toEqual([{ guildId: "1", nodeId: "11" }]);
});
it("保存済み投稿者の同名候補に所属とID不明を示す", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [], nextCursor: null, indexLag: false }),
    },
  });
  nav.setAuthors([{ name: "佐藤", guildIds: ["1", "2"] }]);
  nav.openCandidates("from:佐");
  expect(nav.snapshot().candidates.items).toContainEqual(
    expect.objectContaining({
      kind: "author",
      label: "佐藤",
      affiliation: expect.stringMatching(/サーバーA.*サーバーB.*ID不明/),
    }),
  );
});

it("消去後に届いた検索応答に同じ投稿があっても復活させない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const gate = deferred<SearchOutcome>();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: () => gate.promise },
  });
  nav.updateDraft({ query: "学祭" });
  const done = nav.submit();
  nav.removeMessage("100");
  gate.resolve({
    status: "ok",
    hits: [
      {
        id: "100",
        guildId: "1",
        channelId: "11",
        author: "合成",
        snippet: "消去済み",
        createdAt: "2026-01-01T00:00:00Z",
        edited: false,
        deletedAt: null,
      },
    ],
    nextCursor: null,
    indexLag: false,
  });
  await done;
  expect(nav.snapshot().result).toMatchObject({ kind: "ok", hits: [], empty: true });
});
it("新しい検索の待機中は古い結果と書き出し条件を操作できない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const gate = deferred<SearchOutcome>();
  const search = vi
    .fn()
    .mockResolvedValueOnce({
      status: "ok",
      hits: [
        {
          id: "100",
          guildId: "1",
          channelId: "11",
          author: "合成",
          snippet: "古い",
          createdAt: "2026-01-01T00:00:00Z",
          edited: false,
          deletedAt: null,
        },
      ],
      nextCursor: "next",
      indexLag: false,
    })
    .mockImplementationOnce(() => gate.promise);
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "古い" });
  await nav.submit();
  nav.updateDraft({ query: "新しい" });
  const done = nav.submit();
  expect(nav.openHit("100", 0)).toBeNull();
  expect(nav.snapshot().exportScope).toBeNull();
  expect(await nav.loadMore()).toBe(false);
  gate.resolve({ status: "ok", hits: [], nextCursor: null, indexLag: false });
  await done;
});
it("0件でも未取得ページまたは反映待ちがあれば該当なしにしない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  for (const reply of [
    { status: "ok", hits: [], nextCursor: "next", indexLag: false },
    { status: "ok", hits: [], nextCursor: null, indexLag: true },
  ] satisfies SearchOutcome[]) {
    const nav = createSearchNavigation({
      guilds,
      current: { guildId: "1", nodeId: "11" },
      gateway: { search: async () => reply },
    });
    nav.updateDraft({ query: "学祭" });
    await nav.submit();
    expect(nav.snapshot().result).toMatchObject({ kind: "ok", empty: false });
  }
});
it("スレッドの結果へ移って戻っても検索時の既定範囲を維持する", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({
        status: "ok",
        hits: [
          {
            id: "100",
            guildId: "1",
            channelId: "12",
            author: "合成",
            snippet: "学祭",
            createdAt: "2026-01-01T00:00:00Z",
            edited: false,
            deletedAt: null,
          },
        ],
        nextCursor: null,
        indexLag: false,
      }),
    },
  });
  nav.updateDraft({ query: "学祭" });
  await nav.submit();
  nav.openHit("100", 20);
  nav.setCurrentLocation("1", "12");
  nav.returnToResults();
  expect(nav.snapshot().draft.roots).toEqual([{ guildId: "1", nodeId: "11" }]);
  nav.updateDraft({ query: "次の検索" });
  expect(nav.snapshot().draft.roots).toBeNull();
});
it("入力欄の誤りを編集中に示し、訂正したら消す", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi.fn();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "id:abc" });
  expect(nav.snapshot().validationError).toMatch(/ID|数字/);
  expect(await nav.submit()).toBe(false);
  expect(search).not.toHaveBeenCalled();
  nav.updateDraft({ query: "id:123" });
  expect(nav.snapshot().validationError).toBeNull();
});
it("更新された階層を候補と範囲の解決に使う", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi
    .fn()
    .mockResolvedValue({ status: "ok", hits: [], nextCursor: null, indexLag: false });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  const first = guilds[0];
  if (!first) throw Error("合成サーバーがありません");
  nav.setGuilds([
    {
      ...first,
      nodes: [...first.nodes, channel("13", "新しいスレッド", "thread", "11")],
    },
  ]);
  nav.openCandidates("新しいスレッド");
  expect(nav.snapshot().candidates.items).toContainEqual(
    expect.objectContaining({ kind: "place", selection: { guildId: "1", nodeId: "13" } }),
  );
  nav.updateDraft({ query: "学祭" });
  await nav.submit();
  expect(search.mock.calls[0]?.[0].places).toContainEqual({ guildId: "1", channelId: "13" });
});
it("同じ入力の候補を作り直しても、選んでいた候補を選んだままにする", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: vi.fn() },
  });
  nav.openCandidates("");
  nav.moveCandidate(1);
  nav.moveCandidate(1);
  const chosen = () => {
    const { items, activeIndex } = nav.snapshot().candidates;
    return items[activeIndex]?.key;
  };
  const before = chosen();
  nav.setGuilds(guilds);
  nav.openCandidates("");
  expect(chosen()).toBe(before);
  nav.openCandidates("s");
  expect(nav.snapshot().candidates.activeIndex).toBe(0);
});
it("次ページ待ちの間に消した投稿が遅れた応答で復活しない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const gate = deferred<SearchOutcome>();
  const hit = (id: string) => ({
    id,
    guildId: "1",
    channelId: "11",
    author: "合成",
    snippet: "学祭",
    createdAt: "2026-01-01T00:00:00Z",
    edited: false,
    deletedAt: null,
  });
  const search = vi
    .fn()
    .mockResolvedValueOnce({
      status: "ok",
      hits: [hit("1"), hit("2")],
      nextCursor: "next",
      indexLag: false,
    })
    .mockImplementationOnce(() => gate.promise);
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "学祭" });
  await nav.submit();
  const done = nav.loadMore();
  nav.removeMessage("2");
  gate.resolve({ status: "ok", hits: [hit("2"), hit("3")], nextCursor: null, indexLag: false });
  await done;
  expect(nav.snapshot().result).toMatchObject({
    kind: "ok",
    hits: [expect.objectContaining({ id: "1" }), expect.objectContaining({ id: "3" })],
  });
});
it("消去とセッション終了で保持した投稿者候補を取り除く", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [], nextCursor: null, indexLag: false }),
    },
  });
  nav.setAuthors([{ name: "佐藤", guildIds: ["1"] }]);
  nav.openCandidates("from:佐");
  expect(nav.snapshot().candidates.items).toContainEqual(
    expect.objectContaining({ kind: "author", label: "佐藤" }),
  );
  nav.removeMessage("123");
  expect(nav.snapshot().candidates.items).not.toContainEqual(
    expect.objectContaining({ kind: "author" }),
  );
  nav.setAuthors([{ name: "佐藤", guildIds: ["1"] }]);
  nav.invalidateSession();
  nav.openCandidates("from:佐");
  expect(nav.snapshot().candidates.items).not.toContainEqual(
    expect.objectContaining({ kind: "author" }),
  );
});

it("会話往復後に履歴とスレッド指定を解除して再検索できる", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const hit: SearchHit = {
    id: "1",
    guildId: "1",
    channelId: "11",
    author: "A",
    snippet: "投稿",
    createdAt: "2026-01-01T00:00:00Z",
    edited: false,
    deletedAt: null,
  };
  const search = vi
    .fn()
    .mockResolvedValue({ status: "ok", hits: [hit], nextCursor: null, indexLag: false });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "投稿 history:true threads:false" });
  await nav.submit();
  nav.openHit("1", 0);
  nav.returnToResults();
  nav.updateDraft({ query: "投稿 history:false threads:true" });
  await nav.submit();
  expect(search.mock.calls[1]?.[0].draft).toMatchObject({ history: false, includeThreads: true });
  expect(search.mock.calls[1]?.[0].places.map((p: Place) => p.channelId)).toEqual(["11", "12"]);
});

it("特殊文字の投稿者候補を正しい名前の条件にし入力エラーを解消する", async () => {
  const { createSearchNavigation } = await loadNavigation();
  for (const author of ["A(B)", 'A"B', "A\\B"]) {
    const nav = createSearchNavigation({
      guilds,
      current: { guildId: "1", nodeId: "11" },
      gateway: { search: vi.fn() },
    });
    nav.setAuthors([author]);
    nav.updateDraft({ query: "from:A" });
    nav.openCandidates("from:A");
    nav.selectCandidate();
    const { parseSearchInput } = await import("./query");
    expect(parseSearchInput(nav.snapshot().draft.query)).toMatchObject({
      ok: true,
      condition: { type: "author", value: author },
    });
    expect(nav.snapshot().validationError).toBeNull();
  }
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: vi.fn() },
  });
  nav.updateDraft({ query: "from:" });
  expect(nav.snapshot().validationError).not.toBeNull();
  nav.setAuthors(["佐藤"]);
  nav.openCandidates("from:");
  nav.selectCandidate();
  expect(nav.snapshot().validationError).toBeNull();
});

it("検索後に誤入力しても結果への復帰で入力エラーを破棄する", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const hit: SearchHit = {
    id: "1",
    guildId: "1",
    channelId: "11",
    author: "A",
    snippet: "投稿",
    createdAt: "2026-01-01T00:00:00Z",
    edited: false,
    deletedAt: null,
  };
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [hit], nextCursor: null, indexLag: false }),
    },
  });
  nav.updateDraft({ query: "投稿" });
  await nav.submit();
  nav.openHit("1", 0);
  nav.updateDraft({ query: "id:abc" });
  expect(nav.snapshot().validationError).not.toBeNull();
  nav.returnToResults();
  expect(nav.snapshot().draft.query).toBe("投稿");
  expect(nav.snapshot().validationError).toBeNull();
});

it("検索の時間切れと通信障害を異なる案内にする", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi
    .fn()
    .mockResolvedValueOnce({ status: "timeout" })
    .mockResolvedValueOnce({ status: "unavailable" });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "投稿" });
  await nav.submit();
  expect(nav.snapshot().result).toMatchObject({
    kind: "timeout",
    message: "検索が時間切れになりました。もう一度検索してください。",
  });
  await nav.submit();
  expect(nav.snapshot().result).toMatchObject({
    kind: "unavailable",
    message: "検索サービスに接続できません。もう一度検索してください。",
  });
});

it("会話から戻ると編集中の候補を破棄し復元条件を書き換えない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const hit: SearchHit = {
    id: "1",
    guildId: "1",
    channelId: "11",
    author: "A",
    snippet: "投稿",
    createdAt: "2026-01-01T00:00:00Z",
    edited: false,
    deletedAt: null,
  };
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [hit], nextCursor: null, indexLag: false }),
    },
  });
  nav.updateDraft({ query: "投稿 history:true threads:false" });
  await nav.submit();
  nav.openHit("1", 0);
  nav.updateDraft({ query: "from:" });
  nav.setAuthors(["A(B)"]);
  nav.openCandidates("from:");
  expect(nav.snapshot().candidates.items).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: "author", label: "A(B)" })]),
  );
  nav.returnToResults();
  expect(nav.snapshot().candidates).toMatchObject({ open: false, items: [] });
  nav.selectCandidate();
  expect(nav.snapshot().draft.query).toBe("投稿 history:true threads:false");
});

it("新しい検索中と失敗後には古い検索の書き出し範囲を使えない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const pending = deferred<SearchOutcome>();
  const search = vi
    .fn()
    .mockResolvedValueOnce({ status: "ok", hits: [], nextCursor: "next", indexLag: false })
    .mockReturnValueOnce(pending.promise);
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "first" });
  await nav.submit();
  expect(nav.snapshot().exportScope).not.toBeNull();
  nav.updateDraft({ query: "id:abc" });
  expect(await nav.submit()).toBe(false);
  expect(nav.snapshot().exportScope).toBeNull();
  const result = nav.snapshot().result;
  expect(result.kind === "ok" && result.nextCursor).toBeFalsy();
  nav.updateDraft({ query: "second" });
  const task = nav.submit();
  expect(nav.snapshot().exportScope).toBeNull();
  pending.resolve({ status: "unavailable" });
  await task;
  expect(nav.snapshot().exportScope).toBeNull();
});

it.each([{ query: "id:abc" }, { roots: [] }])(
  "無効な再検索の後に遅延応答が届いても書き出せない %o",
  async (invalid) => {
    const { createSearchNavigation } = await loadNavigation();
    const pending = deferred<SearchOutcome>();
    const nav = createSearchNavigation({
      guilds,
      current: { guildId: "1", nodeId: "11" },
      gateway: { search: () => pending.promise },
    });
    nav.updateDraft({ query: "最初" });
    const task = nav.submit();
    nav.updateDraft(invalid);
    expect(await nav.submit()).toBe(false);
    pending.resolve({ status: "ok", hits: [], nextCursor: "more", indexLag: false });
    await task;
    expect(nav.snapshot()).toMatchObject({ exportScope: null, loading: false });
    expect(await nav.loadMore()).toBe(false);
  },
);

it("意味検索と画像検索を例から見つけ、入力途中の条件を候補で補える", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: async () => ({ status: "ok", hits: [], nextCursor: null, indexLag: false }),
    },
  });
  nav.openCandidates("");
  expect(
    nav
      .snapshot()
      .candidates.items.slice(0, 2)
      .map((c) => c.label),
  ).toEqual(["semantic:", "image:"]);
  for (const [typed, label] of [
    ["sem", "semantic:"],
    ["意味", "semantic:"],
    ["im", "image:"],
    ["画像", "image:"],
  ] as const) {
    nav.openCandidates("from:佐藤 " + typed);
    expect(nav.snapshot().candidates.items[0]).toMatchObject({ kind: "filter", label });
    nav.selectCandidate();
    expect(nav.snapshot().draft.query).toBe("from:佐藤 " + label + '""');
  }
  nav.openCandidates('image:"海" so');
  expect(nav.snapshot().candidates.items.map((c) => c.label)).toContain("sort:newest");
  nav.openCandidates('semantic:"予算" li');
  expect(nav.snapshot().candidates.items[0]?.label).toBe("limit:");
  nav.openCandidates('semantic:"予算" im');
  expect(nav.snapshot().candidates.items.map((c) => c.label)).not.toContain("image:");
});

it("inの指定だけに限定し削除後は現在地に戻し、不明な範囲は送信しない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi
    .fn()
    .mockResolvedValue({ status: "ok", hits: [], nextCursor: null, indexLag: false });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: 'in:"サーバーB/雑談" image:"海"' });
  expect(await nav.submit()).toBe(true);
  expect(search.mock.calls[0]?.[0].places).toEqual([{ guildId: "2", channelId: "21" }]);
  nav.updateDraft({ query: 'image:"海"' });
  expect(await nav.submit()).toBe(true);
  expect(search.mock.calls[1]?.[0].places.map((p: Place) => p.channelId)).toEqual(["11", "12"]);
  for (const query of ["in: 予算", "in:存在しない 予算", "(in:雑談 OR 海)"]) {
    nav.updateDraft({ query });
    expect(await nav.submit()).toBe(false);
  }
  expect(search).toHaveBeenCalledTimes(2);
});
it("途中の語だけを補完し、引用内の語を候補にしない", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: vi.fn() },
  });
  const open = nav.openCandidates as (q: string, caret?: number) => void;
  open("海 fr ext:png", 4);
  nav.selectCandidate();
  expect(nav.snapshot().draft.query).toBe("海 from: ext:png");
  open('semantic:"hello fr');
  expect(nav.snapshot().candidates.items).toEqual([]);
  open("in:雑");
  expect(nav.snapshot().candidates.items.filter((c) => c.kind === "place")).toHaveLength(2);
  open("添付");
  expect(nav.snapshot().candidates.items.map((c) => c.label)).toContain("has:attachment");
  open("ext:");
  expect(nav.snapshot().candidates.items.map((c) => c.label)).toContain("ext:png");
});

it("日本語から日付や場所を補完し、指定済みの並び順を重ねず引用の修正後も検索できる", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi
    .fn()
    .mockResolvedValue({ status: "ok", hits: [], nextCursor: null, indexLag: false });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  const labels = (q: string) => {
    nav.openCandidates(q);
    return nav.snapshot().candidates.items.map((c) => c.label);
  };
  expect(labels("場所")).toContain("in:");
  expect(labels("期間")).toEqual(["after:", "before:"]);
  expect(labels("in:サーバーB/雑")).toEqual(["雑談"]);
  expect(labels('image:"海" sort:newest ')).not.toContain("sort:oldest");
  expect(labels('image:"海" limit:5 ')).not.toContain("limit:");
  expect(labels("after:").length).toBeGreaterThan(1);
  nav.selectCandidate();
  expect(await nav.submit()).toBe(true);
  nav.updateDraft({ query: 'semantic:"予' });
  nav.updateDraft({ query: 'semantic:"予算"' });
  expect(await nav.submit()).toBe(true);
});

it("移動後の新規検索は移動先を使い、ID表記に似た名前も選択した場所に限定する", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const search = vi
    .fn()
    .mockResolvedValue({ status: "ok", hits: [], nextCursor: null, indexLag: false });
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search },
  });
  nav.updateDraft({ query: "会議" });
  await nav.submit();
  nav.setCurrentLocation("2", "21");
  expect(nav.snapshot().draft.roots).toBeNull();
  nav.updateDraft({ query: "予算" });
  await nav.submit();
  expect(nav.snapshot().exportScope?.places).toEqual([{ guildId: "2", channelId: "21" }]);
  nav.setGuilds(guilds.map((g) => (g.id === "2" ? { ...g, name: "#1/11" } : g)));
  nav.openCandidates("予算 in:#1");
  nav.selectCandidate();
  await nav.submit();
  expect(nav.snapshot().exportScope?.places).toEqual([{ guildId: "2", channelId: "21" }]);
});
