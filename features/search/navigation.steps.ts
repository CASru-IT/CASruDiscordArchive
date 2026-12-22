import { expect } from "@playwright/test";
import type { Guild, Node } from "../../packages/scope/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

type ScopeSelection = { guildId: string; nodeId: string | null };
type PlaceInfo = {
  guildId: string;
  guildName: string;
  channelId: string;
  channelName: string;
  kind: "channel" | "thread";
  categoryName: string | null;
  parentChannelName: string | null;
  breadcrumb: string;
};
type Candidate =
  | {
      kind: "place";
      key: string;
      label: string;
      affiliation: string;
      selection: ScopeSelection;
      nodeKind: "guild" | "category" | "channel" | "thread";
    }
  | { kind: "filter"; key: string; label: string; description: string };
type SearchCriteria = {
  query: string;
  mode: "plain" | "regex";
  history: boolean;
  includeThreads: boolean;
  roots: ScopeSelection[] | null;
  author?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  attachment?: { has?: boolean; kind?: string; name?: string } | undefined;
  state?: { edited?: boolean; deleted?: boolean } | undefined;
  messageId?: string | undefined;
};
type SearchHit = {
  id: string;
  guildId: string;
  channelId: string;
  author: string;
  snippet: string;
  createdAt: string;
  edited: boolean;
  deletedAt: string | null;
  matchedRevision?: number;
};
type SearchOutcome =
  | {
      status: "ok";
      hits: SearchHit[];
      total?: number;
      nextCursor: string | null;
      indexLag: boolean;
    }
  | { status: "rejected"; reason: string }
  | { status: "timeout"; reason?: string }
  | { status: "unavailable"; reason?: string }
  | { status: "unauthorized" };
type SearchRequest = {
  criteria: SearchCriteria;
  places: { guildId: string; channelId: string }[];
  cursor: string | null;
};
type SearchResultView =
  | { kind: "idle" }
  | {
      kind: "ok";
      hits: (SearchHit & { place: PlaceInfo | null })[];
      total?: number;
      nextCursor: string | null;
      indexLag: boolean;
      empty: boolean;
    }
  | { kind: "rejected" | "timeout" | "unavailable"; message: string };
type SearchViewState = {
  mode: "conversation" | "results";
  draft: SearchCriteria;
  validationError: string | null;
  candidates: { open: boolean; items: Candidate[]; activeIndex: number };
  loading: boolean;
  result: SearchResultView;
  scrollTop: number;
  focusedHitId: string | null;
  highlighted: { guildId: string; channelId: string; messageId: string } | null;
  canReturn: boolean;
  exportScope: {
    criteria: SearchCriteria;
    places: { guildId: string; channelId: string }[];
    includeThreads: boolean;
  } | null;
};
type SearchNavigation = {
  snapshot: () => SearchViewState;
  setCurrentLocation: (guildId: string, nodeId: string) => void;
  updateDraft: (patch: Partial<SearchCriteria>) => void;
  openCandidates: (input: string) => void;
  moveCandidate: (delta: 1 | -1) => void;
  selectCandidate: () => void;
  closeCandidates: () => void;
  submit: () => Promise<boolean>;
  loadMore: () => Promise<boolean>;
  openHit: (
    hitId: string,
    scrollTop: number,
  ) => { guildId: string; channelId: string; messageId: string } | null;
  returnToResults: () => { scrollTop: number; focusedHitId: string | null } | null;
  removeMessage: (messageId: string) => void;
  closeSearch: () => void;
  invalidateSession: () => void;
};
type SearchNavigationModule = {
  describePlace: (guilds: Guild[], guildId: string, channelId: string) => PlaceInfo | null;
  suggestCandidates: (guilds: Guild[], input: string) => Candidate[];
  createSearchNavigation: (options: {
    guilds: Guild[];
    current: { guildId: string; nodeId: string };
    gateway: { search: (request: SearchRequest) => Promise<SearchOutcome> };
    onUnauthorized?: () => void;
  }) => SearchNavigation;
};

async function loadNavigation(): Promise<SearchNavigationModule> {
  const target = new URL("../../apps/web/src/features/search/navigation.ts", import.meta.url).href;
  let loaded: Partial<SearchNavigationModule> | undefined;
  try {
    loaded = (await import(target)) as Partial<SearchNavigationModule>;
  } catch {
    loaded = undefined;
  }
  expect(
    loaded?.createSearchNavigation,
    "検索結果と会話の往復状態管理 (apps/web/src/features/search/navigation.ts) が未実装です",
  ).toBeTypeOf("function");
  return loaded as SearchNavigationModule;
}

function node(
  id: string,
  name: string,
  kind: Node["kind"],
  parentId: string | null,
  extra?: Partial<Node>,
): Node {
  return {
    id,
    name,
    kind,
    parentId,
    rule: "inherit",
    accessible: true,
    ...extra,
  };
}

function syntheticGuilds(): Guild[] {
  return [
    {
      id: "1",
      name: "サーバーA",
      enabledSince: "2026-01-01T00:00:00.000Z",
      nodes: [
        node("10", "運営", "category", null),
        node("11", "雑談", "channel", "10"),
        node("12", "ステージ班", "thread", "11"),
        node("13", "音響班", "thread", "11"),
        node("14", "お知らせ", "channel", null),
      ],
    },
    {
      id: "2",
      name: "サーバーB",
      enabledSince: "2026-01-01T00:00:00.000Z",
      nodes: [
        node("20", "企画", "category", null, { rule: "exclude" }),
        node("21", "雑談", "channel", "20", { rule: "exclude", accessible: false }),
      ],
    },
    {
      id: "3",
      name: "サーバーC",
      enabledSince: null,
      nodes: [node("31", "雑談", "channel", null)],
    },
    {
      id: "4",
      name: "サーバーD",
      enabledSince: "2026-01-01T00:00:00.000Z",
      source: "left",
      nodes: [
        node("41", "雑談", "channel", null, { removed: true }),
        node("42", "受付班", "thread", "41", { removed: true }),
      ],
    },
  ];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type ScenarioContext = {
  guilds: Guild[];
  nav: SearchNavigation;
  requests: SearchRequest[];
  nextOutcome: () => Promise<SearchOutcome>;
  pending: ReturnType<typeof deferred<SearchOutcome>>[];
  opened?: { guildId: string; channelId: string; messageId: string } | null;
  returned?: { scrollTop: number; focusedHitId: string | null } | null;
  candidates?: Candidate[];
  unauthorizedCount: number;
};

const contexts = new WeakMap<object, ScenarioContext>();

function ctx(key: object): ScenarioContext {
  const value = contexts.get(key);
  if (!value) throw Error("検索シナリオの前提が初期化されていません");
  return value;
}

async function setup(key: object, outcome?: SearchOutcome) {
  const mod = await loadNavigation();
  const guilds = syntheticGuilds();
  const requests: SearchRequest[] = [];
  const pending: ReturnType<typeof deferred<SearchOutcome>>[] = [];
  const state: ScenarioContext = {
    guilds,
    requests,
    pending,
    unauthorizedCount: 0,
    nextOutcome: async () =>
      outcome ?? {
        status: "ok",
        hits: [
          {
            id: "1001",
            guildId: "1",
            channelId: "11",
            author: "司会",
            snippet: "学祭の集合時刻を共有します",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deletedAt: null,
          },
          {
            id: "1002",
            guildId: "1",
            channelId: "12",
            author: "担当A",
            snippet: "学祭ステージの機材の配置案",
            createdAt: "2026-05-01T10:00:00.000Z",
            edited: true,
            deletedAt: null,
            matchedRevision: 1,
          },
        ],
        total: 2,
        nextCursor: "cursor-2",
        indexLag: false,
      },
    nav: null as unknown as SearchNavigation,
  };
  state.nav = mod.createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: {
      search: (request) => {
        requests.push(request);
        return state.nextOutcome();
      },
    },
    onUnauthorized: () => {
      state.unauthorizedCount++;
    },
  });
  contexts.set(key, state);
  return { mod, state };
}

Given("サーバーAからDに同名の「雑談」と配下のスレッドが保存されている", async ({ search }) => {
  await setup(search, {
    status: "ok",
    hits: [
      {
        id: "2001",
        guildId: "1",
        channelId: "11",
        author: "司会",
        snippet: "学祭の案内",
        createdAt: "2026-05-01T09:00:00.000Z",
        edited: false,
        deletedAt: null,
      },
      {
        id: "2002",
        guildId: "2",
        channelId: "21",
        author: "企画担当",
        snippet: "学祭の予算",
        createdAt: "2026-05-01T09:10:00.000Z",
        edited: false,
        deletedAt: null,
      },
      {
        id: "2003",
        guildId: "4",
        channelId: "42",
        author: "受付",
        snippet: "学祭の受付手順",
        createdAt: "2026-05-01T09:20:00.000Z",
        edited: false,
        deletedAt: null,
      },
    ],
    total: 3,
    nextCursor: null,
    indexLag: false,
  });
});

When(
  "検索バーで「雑談」の候補を開き、サーバーAとサーバーBの「雑談」とサーバーDのスレッドを範囲に加える",
  async ({ search }) => {
    const state = ctx(search);
    state.nav.openCandidates("雑談");
    state.candidates = state.nav.snapshot().candidates.items;
    state.nav.updateDraft({
      query: "学祭",
      roots: [
        { guildId: "1", nodeId: "11" },
        { guildId: "2", nodeId: "21" },
        { guildId: "4", nodeId: "42" },
      ],
    });
    expect(await state.nav.submit()).toBe(true);
  },
);

Then("同名の候補と検索結果にサーバー名と階層が表示され、IDで区別される", ({ search }) => {
  const state = ctx(search);
  const placeCandidates = (state.candidates ?? []).filter((item) => item.kind === "place");
  expect(placeCandidates.length).toBeGreaterThanOrEqual(4);
  const keys = new Set(placeCandidates.map((item) => item.key));
  expect(keys.size).toBe(placeCandidates.length);
  const affiliations = placeCandidates.map((item) => item.affiliation);
  expect(affiliations.some((text) => text.includes("サーバーA"))).toBe(true);
  expect(affiliations.some((text) => text.includes("サーバーB"))).toBe(true);
  expect(affiliations.some((text) => text.includes("サーバーD"))).toBe(true);

  const view = state.nav.snapshot();
  expect(view.result.kind).toBe("ok");
  if (view.result.kind !== "ok") return;
  const breadcrumbs = view.result.hits.map((hit) => hit.place?.breadcrumb);
  expect(breadcrumbs[0]).toContain("サーバーA");
  expect(breadcrumbs[0]).toContain("雑談");
  expect(breadcrumbs[1]).toContain("サーバーB");
  expect(breadcrumbs[1]).toContain("雑談");
  expect(breadcrumbs[2]).toContain("サーバーD");
  expect(breadcrumbs[2]).toContain("受付班");
});

Then("取得対象から除外された場所も検索範囲に含められる", ({ search }) => {
  const state = ctx(search);
  const sent = state.requests
    .at(-1)
    ?.places.map((p) => `${p.guildId}/${p.channelId}`)
    .sort();
  expect(sent).toEqual(["1/11", "1/12", "1/13", "2/21", "4/42"]);
});

Given("サーバーAの「雑談」を開いて「学祭」を検索し結果一覧を表示している", async ({ search }) => {
  const { state } = await setup(search);
  state.nav.updateDraft({
    query: "学祭",
    includeThreads: false,
    roots: [
      { guildId: "1", nodeId: "11" },
      { guildId: "1", nodeId: "12" },
    ],
  });
  expect(await state.nav.submit()).toBe(true);
  expect(state.nav.snapshot().mode).toBe("results");
});

When("結果一覧を途中までスクロールして別スレッドの投稿を開く", ({ search }) => {
  const state = ctx(search);
  state.opened = state.nav.openHit("1002", 420);
});

Then("該当スレッドの投稿が強調され、検索結果へ戻る操作が使える", ({ search }) => {
  const state = ctx(search);
  expect(state.opened).toEqual({ guildId: "1", channelId: "12", messageId: "1002" });
  const view = state.nav.snapshot();
  expect(view.mode).toBe("conversation");
  expect(view.highlighted).toEqual({ guildId: "1", channelId: "12", messageId: "1002" });
  expect(view.canReturn).toBe(true);
});

When("別のチャンネルを見てから検索結果へ戻る", ({ search }) => {
  const state = ctx(search);
  state.nav.setCurrentLocation("1", "14");
  state.returned = state.nav.returnToResults();
});

Then(
  "検索条件と結果一覧、スクロール位置と直前に選んだ項目が再検索なしで復元される",
  ({ search }) => {
    const state = ctx(search);
    expect(state.requests).toHaveLength(1);
    expect(state.returned).toEqual({ scrollTop: 420, focusedHitId: "1002" });
    const view = state.nav.snapshot();
    expect(view.mode).toBe("results");
    expect(view.draft.query).toBe("学祭");
    expect(view.scrollTop).toBe(420);
    expect(view.focusedHitId).toBe("1002");
    expect(view.result.kind).toBe("ok");
    if (view.result.kind === "ok") {
      expect(view.result.hits.map((hit) => hit.id)).toEqual(["1001", "1002"]);
    }
  },
);

Then("全件書き出し用の条件にスレッド除外を含む検索条件全体が引き継がれる", ({ search }) => {
  const state = ctx(search);
  const scope = state.nav.snapshot().exportScope;
  expect(scope).toEqual({
    criteria: expect.objectContaining({ query: "学祭", includeThreads: false }),
    includeThreads: false,
    places: [
      { guildId: "1", channelId: "11" },
      { guildId: "1", channelId: "12" },
    ],
  });
});

Given("サーバーAの「雑談」を開いて検索を実行する準備ができている", async ({ search }) => {
  await setup(search);
});

When("検索の応答が「{word}」で返る", async ({ search }, kind: string) => {
  const state = ctx(search);
  const outcomes: Record<string, SearchOutcome> = {
    該当なし: { status: "ok", hits: [], total: 0, nextCursor: null, indexLag: false },
    反映待ちあり: {
      status: "ok",
      hits: [
        {
          id: "3001",
          guildId: "1",
          channelId: "11",
          author: "司会",
          snippet: "反映待ちの検証",
          createdAt: "2026-05-01T11:00:00.000Z",
          edited: false,
          deletedAt: null,
        },
      ],
      total: 1,
      nextCursor: null,
      indexLag: true,
    },
    条件拒否: { status: "rejected", reason: "正規表現が長すぎます" },
    時間切れ: { status: "timeout", reason: "検索が時間内に完了しませんでした" },
    通信障害: { status: "unavailable", reason: "検索サービスに接続できません" },
  };
  const reply = outcomes[kind];
  if (!reply) throw Error(`未知の応答種別: ${kind}`);
  state.nextOutcome = async () => reply;
  state.nav.updateDraft({ query: "検証語" });
  await state.nav.submit();
});

Then(
  "画面の状態は「{word}」になり、入力済みの検索条件は保たれる",
  ({ search }, expected: string) => {
    const state = ctx(search);
    const view = state.nav.snapshot();
    expect(view.draft.query).toBe("検証語");
    if (expected === "0件") {
      expect(view.result).toMatchObject({ kind: "ok", empty: true, indexLag: false });
    } else if (expected === "結果と反映待ち") {
      expect(view.result).toMatchObject({ kind: "ok", empty: false, indexLag: true });
    } else if (expected === "拒否エラー") {
      expect(view.result.kind).toBe("rejected");
    } else if (expected === "時間切れエラー") {
      expect(view.result.kind).toBe("timeout");
    } else if (expected === "障害エラー") {
      expect(view.result.kind).toBe("unavailable");
    } else {
      throw Error(`未知の期待状態: ${expected}`);
    }
  },
);

When("未知の場所や逆転した日時範囲を指定して検索しようとする", async ({ search }) => {
  const state = ctx(search);
  state.nav.updateDraft({
    query: "学祭",
    roots: [{ guildId: "1", nodeId: "9999" }],
  });
  expect(await state.nav.submit()).toBe(false);
  expect(state.nav.snapshot().validationError).toBeTruthy();

  state.nav.updateDraft({
    roots: [{ guildId: "1", nodeId: "11" }],
    from: "2026-05-10T00:00:00.000Z",
    to: "2026-05-01T00:00:00.000Z",
  });
  expect(await state.nav.submit()).toBe(false);
});

Then("検索は送信されず訂正案内が出る", ({ search }) => {
  const state = ctx(search);
  expect(state.requests).toHaveLength(0);
  expect(state.nav.snapshot().validationError).toBeTruthy();
});

When("有効な範囲と条件に直して検索する", async ({ search }) => {
  const state = ctx(search);
  state.nav.updateDraft({
    roots: [{ guildId: "1", nodeId: "11" }],
    from: "2026-05-01T00:00:00.000Z",
    to: "2026-05-10T00:00:00.000Z",
  });
  expect(await state.nav.submit()).toBe(true);
});

Then("検証エラーが消えて検索が実行される", ({ search }) => {
  const state = ctx(search);
  expect(state.nav.snapshot().validationError).toBeNull();
  expect(state.requests).toHaveLength(1);
  expect(state.nav.snapshot().result.kind).toBe("ok");
});

Given("サーバーAの「雑談」を開いて1回目の検索の応答を保留している", async ({ search }) => {
  const { state } = await setup(search);
  const first = deferred<SearchOutcome>();
  state.pending.push(first);
  state.nextOutcome = () => first.promise;
  state.nav.updateDraft({ query: "古い条件" });
  void state.nav.submit();
  expect(state.nav.snapshot().loading).toBe(true);
});

When("応答を待たずに別の条件で2回目の検索を実行し、2回目が先に完了する", async ({ search }) => {
  const state = ctx(search);
  const second = deferred<SearchOutcome>();
  state.pending.push(second);
  state.nextOutcome = () => second.promise;
  state.nav.updateDraft({ query: "新しい条件" });
  const running = state.nav.submit();
  second.resolve({
    status: "ok",
    hits: [
      {
        id: "5002",
        guildId: "1",
        channelId: "11",
        author: "司会",
        snippet: "新しい条件の結果",
        createdAt: "2026-05-02T10:00:00.000Z",
        edited: false,
        deletedAt: null,
      },
    ],
    total: 1,
    nextCursor: null,
    indexLag: false,
  });
  await running;
});

When("遅れて1回目の応答が届く", async ({ search }) => {
  const state = ctx(search);
  state.pending[0]?.resolve({
    status: "ok",
    hits: [
      {
        id: "5001",
        guildId: "1",
        channelId: "11",
        author: "司会",
        snippet: "古い条件の結果",
        createdAt: "2026-05-01T10:00:00.000Z",
        edited: false,
        deletedAt: null,
      },
    ],
    total: 1,
    nextCursor: null,
    indexLag: false,
  });
  await Promise.resolve();
});

Then("2回目の検索結果だけが維持される", ({ search }) => {
  const state = ctx(search);
  const view = state.nav.snapshot();
  expect(view.loading).toBe(false);
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits.map((hit) => hit.id)).toEqual(["5002"]);
  }
});

When("3回目の検索の応答を保留したまま検索を閉じる", ({ search }) => {
  const state = ctx(search);
  const third = deferred<SearchOutcome>();
  state.pending.push(third);
  state.nextOutcome = () => third.promise;
  state.nav.updateDraft({ query: "閉じる直前の検索" });
  void state.nav.submit();
  state.nav.closeSearch();
});

When("遅れて3回目の応答が届く", async ({ search }) => {
  const state = ctx(search);
  state.pending[2]?.resolve({
    status: "ok",
    hits: [
      {
        id: "5003",
        guildId: "1",
        channelId: "11",
        author: "司会",
        snippet: "閉じたあとに届いた結果",
        createdAt: "2026-05-03T10:00:00.000Z",
        edited: false,
        deletedAt: null,
      },
    ],
    total: 1,
    nextCursor: null,
    indexLag: false,
  });
  await Promise.resolve();
});

Then("通常の会話表示が維持される", ({ search }) => {
  const state = ctx(search);
  const view = state.nav.snapshot();
  expect(view.mode).toBe("conversation");
  expect(view.canReturn).toBe(false);
  expect(view.result.kind).toBe("idle");
});

When("選択していた投稿が消去されたと分かる", ({ search }) => {
  const state = ctx(search);
  state.nav.openHit("1001", 120);
  state.nav.returnToResults();
  state.nav.removeMessage("1001");
});

Then("その投稿は結果一覧から即時に除かれ、残りの項目へフォーカス先が移る", ({ search }) => {
  const state = ctx(search);
  const view = state.nav.snapshot();
  expect(view.highlighted).toBeNull();
  expect(view.focusedHitId).toBe("1002");
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits.map((hit) => hit.id)).toEqual(["1002"]);
  }
});

When("検索の応答を保留したままログアウトする", ({ search }) => {
  const state = ctx(search);
  const held = deferred<SearchOutcome>();
  state.pending.push(held);
  state.nextOutcome = () => held.promise;
  state.nav.updateDraft({ query: "ログアウト直前" });
  void state.nav.submit();
  state.nav.invalidateSession();
});

When("遅れて検索の応答が届く", async ({ search }) => {
  const state = ctx(search);
  state.pending.at(-1)?.resolve({
    status: "ok",
    hits: [
      {
        id: "9001",
        guildId: "1",
        channelId: "11",
        author: "司会",
        snippet: "ログアウト後に届いた機密",
        createdAt: "2026-05-04T10:00:00.000Z",
        edited: false,
        deletedAt: null,
      },
    ],
    total: 1,
    nextCursor: null,
    indexLag: false,
  });
  await Promise.resolve();
});

Then("保持していた検索条件と結果はすべて消え、応答が届いても復活しない", ({ search }) => {
  const state = ctx(search);
  const view = state.nav.snapshot();
  expect(view.mode).toBe("conversation");
  expect(view.draft.query).toBe("");
  expect(view.result.kind).toBe("idle");
  expect(view.canReturn).toBe(false);
  expect(view.exportScope).toBeNull();
  expect(view.highlighted).toBeNull();
});
