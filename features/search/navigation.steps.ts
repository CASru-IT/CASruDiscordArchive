import { expect } from "@playwright/test";
import type { Guild, Node } from "../../packages/scope/src/index.js";
import { Given, Then, When } from "../fixtures.ts";
import type {
  Candidate,
  SearchNavigation,
  SearchNavigationModule,
  SearchOutcome,
  SearchRequest,
} from "./navigation.contract.ts";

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
  ).toBeInstanceOf(Function);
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

type PendingCall = {
  gate: ReturnType<typeof deferred<SearchOutcome>>;
  done: Promise<boolean>;
};

type ScenarioContext = {
  guilds: Guild[];
  nav: SearchNavigation;
  requests: SearchRequest[];
  nextOutcome: () => Promise<SearchOutcome>;
  pending: PendingCall[];
  opened?: { guildId: string; channelId: string; messageId: string } | null;
  returned?: { scrollTop: number; focusedHitId: string | null } | null;
  candidates?: Candidate[];
  validationMessages: string[];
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
  const state: ScenarioContext = {
    guilds,
    requests,
    pending: [],
    validationMessages: [],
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
            deletedAt: "2026-05-01T12:00:00.000Z",
          },
          {
            id: "1002",
            guildId: "1",
            channelId: "12",
            author: "担当A",
            snippet: "学祭ステージの機材の配置案（初版）",
            createdAt: "2026-05-01T10:00:00.000Z",
            edited: true,
            deletedAt: null,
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

function selectPlaceByKeyboard(
  nav: SearchNavigation,
  input: string,
  guildId: string,
  nodeId: string,
) {
  nav.openCandidates(nav.snapshot().draft.query + input);
  const { items } = nav.snapshot().candidates;
  const index = items.findIndex(
    (item) =>
      item.kind === "place" &&
      item.selection.guildId === guildId &&
      item.selection.nodeId === nodeId,
  );
  expect(index, `候補 ${guildId}/${nodeId} が見つかりません`).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < index; i++) nav.moveCandidate(1);
  expect(nav.snapshot().candidates.activeIndex).toBe(index);
  nav.selectCandidate();
  expect(nav.snapshot().candidates.open).toBe(false);
  return items;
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
  "検索バーで候補をキーボード操作してサーバーAとサーバーBの「雑談」とサーバーDのスレッドを範囲に加える",
  async ({ search }) => {
    const state = ctx(search);
    state.candidates = selectPlaceByKeyboard(state.nav, "雑談", "1", "11");
    selectPlaceByKeyboard(state.nav, "雑談", "2", "21");
    selectPlaceByKeyboard(state.nav, "受付班", "4", "42");
    const selected = state.nav.snapshot().draft.query;
    state.nav.openCandidates(selected + "雑談");
    state.nav.closeCandidates();
    expect(state.nav.snapshot().candidates.open).toBe(false);
    state.nav.updateDraft({ query: selected + "学祭" });
    expect(await state.nav.submit()).toBe(true);
  },
);

Then("同名の候補と検索結果にサーバー名と階層が表示され、IDで区別される", ({ search }) => {
  const state = ctx(search);
  const placeCandidates = (state.candidates ?? []).filter((item) => item.kind === "place");
  expect(placeCandidates.length).toBeGreaterThanOrEqual(4);
  expect(new Set(placeCandidates.map((item) => item.key)).size).toBe(placeCandidates.length);
  const candidateA = placeCandidates.find(
    (item) => item.selection.guildId === "1" && item.selection.nodeId === "11",
  );
  const candidateB = placeCandidates.find(
    (item) => item.selection.guildId === "2" && item.selection.nodeId === "21",
  );
  expect(candidateA?.affiliation).toContain("サーバーA");
  expect(candidateA?.affiliation).toContain("運営");
  expect(candidateB?.affiliation).toContain("サーバーB");
  expect(candidateB?.affiliation).toContain("企画");
  expect(candidateA?.key).not.toBe(candidateB?.key);

  const view = state.nav.snapshot();
  expect(view.result.kind).toBe("ok");
  if (view.result.kind !== "ok") return;
  const places = view.result.hits.map((hit) => hit.place);
  expect(places[0]).toMatchObject({
    guildId: "1",
    channelId: "11",
    guildName: "サーバーA",
    categoryName: "運営",
    channelName: "雑談",
  });
  expect(places[0]?.breadcrumb).toContain("サーバーA");
  expect(places[0]?.breadcrumb).toContain("運営");
  expect(places[1]).toMatchObject({
    guildId: "2",
    channelId: "21",
    guildName: "サーバーB",
    categoryName: "企画",
    channelName: "雑談",
  });
  expect(places[2]).toMatchObject({
    guildId: "4",
    channelId: "42",
    guildName: "サーバーD",
    parentChannelName: "雑談",
    channelName: "受付班",
  });
});

Then("取得対象から除外された場所も検索範囲に含められる", ({ search }) => {
  const state = ctx(search);
  const sent = state.requests
    .at(-1)
    ?.places.map((p) => `${p.guildId}/${p.channelId}`)
    .sort();
  expect(sent).toEqual(["1/11", "1/12", "1/13", "2/21", "4/42"]);
});

When("範囲を変えずに検索する", async ({ search }) => {
  const state = ctx(search);
  state.nav.updateDraft({ query: "学祭" });
  expect(await state.nav.submit()).toBe(true);
});

Then("現在の「雑談」と配下のスレッドだけが検索される", ({ search }) => {
  const state = ctx(search);
  const sent = state.requests
    .at(-1)
    ?.places.map((p) => `${p.guildId}/${p.channelId}`)
    .sort();
  expect(sent).toEqual(["1/11", "1/12", "1/13"]);
});

When("検索範囲をすべて外して空のまま検索しようとする", async ({ search }) => {
  const state = ctx(search);
  state.nav.updateDraft({ roots: [] });
  expect(await state.nav.submit()).toBe(false);
});

Then("全体へ広げず、範囲の選択を促す訂正案内が出て検索は送信されない", ({ search }) => {
  const state = ctx(search);
  expect(state.requests).toHaveLength(1);
  expect(state.nav.snapshot().validationError).toMatch(/範囲|選択/);
});

Given(
  "サーバーAの「雑談」を開いて履歴を含め編集済みと削除済み投稿を「学祭」で検索している",
  async ({ search }) => {
    const { state } = await setup(search);
    state.nav.updateDraft({
      query: "学祭",
      history: true,
      includeThreads: false,
      roots: [
        { guildId: "1", nodeId: "11" },
        { guildId: "1", nodeId: "12" },
      ],
    });
    expect(await state.nav.submit()).toBe(true);
    expect(state.nav.snapshot().mode).toBe("results");
  },
);

When("結果一覧を途中までスクロールして別スレッドの投稿を開く", ({ search }) => {
  const state = ctx(search);
  state.opened = state.nav.openHit("1002", 420);
});

Then(
  "編集済みとDiscordで削除済みを区別でき、該当スレッドの投稿が強調されて検索結果へ戻れる",
  ({ search }) => {
    const state = ctx(search);
    expect(state.opened).toEqual({ guildId: "1", channelId: "12", messageId: "1002" });
    const view = state.nav.snapshot();
    expect(view.mode).toBe("conversation");
    expect(view.highlighted).toEqual({ guildId: "1", channelId: "12", messageId: "1002" });
    expect(view.canReturn).toBe(true);
    expect(view.result.kind).toBe("ok");
    if (view.result.kind === "ok") {
      expect(view.result.hits[0]?.deletedAt).not.toBeNull();
      expect(view.result.hits[1]?.edited).toBe(true);
      expect(state.requests.at(-1)?.draft.history).toBe(true);
    }
  },
);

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
    expect(view.draft.history).toBe(true);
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
  expect(state.nav.snapshot().exportScope).toEqual({
    draft: expect.objectContaining({ query: "学祭", history: true, includeThreads: false }),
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
    "0件反映待ち": { status: "ok", hits: [], nextCursor: null, indexLag: true },
    空ページ続き: { status: "ok", hits: [], nextCursor: "next", indexLag: false },
    条件拒否: { status: "rejected", reason: "検索条件が上限を超えています" },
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
    } else if (expected === "反映待ち") {
      expect(view.result).toMatchObject({ kind: "ok", hits: [], empty: false, indexLag: true });
    } else if (expected === "続きを取得") {
      expect(view.result).toMatchObject({ kind: "ok", hits: [], empty: false, nextCursor: "next" });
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

When(
  "未知の場所、逆転した日時範囲、不正なメッセージIDを順に指定して検索しようとする",
  async ({ search }) => {
    const state = ctx(search);
    state.validationMessages = [];

    state.nav.updateDraft({ query: "学祭", roots: [{ guildId: "1", nodeId: "9999" }] });
    expect(await state.nav.submit()).toBe(false);
    state.validationMessages.push(state.nav.snapshot().validationError ?? "");

    state.nav.updateDraft({
      roots: [{ guildId: "1", nodeId: "11" }],
      from: "2026-05-10T00:00:00.000Z",
      to: "2026-05-01T00:00:00.000Z",
    });
    expect(await state.nav.submit()).toBe(false);
    state.validationMessages.push(state.nav.snapshot().validationError ?? "");

    state.nav.updateDraft({ from: undefined, to: undefined, messageId: "abc-invalid" });
    expect(await state.nav.submit()).toBe(false);
    state.validationMessages.push(state.nav.snapshot().validationError ?? "");
  },
);

Then("いずれも検索は送信されず、原因と直し方が分かる訂正案内が出る", ({ search }) => {
  const state = ctx(search);
  expect(state.requests).toHaveLength(0);
  expect(state.validationMessages[0]).toMatch(/見つかりません|不明|範囲/);
  expect(state.validationMessages[1]).toMatch(/日時|開始|終了|前後/);
  expect(state.validationMessages[2]).toMatch(/ID|数字/);
});

When("有効な範囲と条件に直して検索する", async ({ search }) => {
  const state = ctx(search);
  state.nav.updateDraft({
    roots: [{ guildId: "1", nodeId: "11" }],
    from: "2026-05-01T00:00:00.000Z",
    to: "2026-05-10T00:00:00.000Z",
    messageId: "1234567890",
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
  const gate = deferred<SearchOutcome>();
  state.nextOutcome = () => gate.promise;
  state.nav.updateDraft({ query: "古い条件" });
  state.pending.push({ gate, done: state.nav.submit() });
  expect(state.nav.snapshot().loading).toBe(true);
});

When("応答を待たずに別の条件で2回目の検索を実行し、2回目が先に完了する", async ({ search }) => {
  const state = ctx(search);
  const gate = deferred<SearchOutcome>();
  state.nextOutcome = () => gate.promise;
  state.nav.updateDraft({ query: "新しい条件" });
  const done = state.nav.submit();
  gate.resolve({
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
    total: 2,
    nextCursor: "page-2",
    indexLag: false,
  });
  expect(await done).toBe(true);
});

When("遅れて1回目の応答が届く", async ({ search }) => {
  const first = ctx(search).pending.shift();
  if (!first) throw Error("1回目の保留要求がありません");
  first.gate.resolve({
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
  expect(await first.done).toBe(false);
});

Then("2回目の検索結果だけが維持される", ({ search }) => {
  const view = ctx(search).nav.snapshot();
  expect(view.loading).toBe(false);
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits.map((hit) => hit.id)).toEqual(["5002"]);
  }
});

When(
  "次ページの重複結果を読み込み、さらに次ページ待ちの間に新しい検索を割り込ませる",
  async ({ search }) => {
    const state = ctx(search);
    state.nextOutcome = async () => ({
      status: "ok",
      hits: [
        {
          id: "5002",
          guildId: "1",
          channelId: "11",
          author: "司会",
          snippet: "重複する1件目",
          createdAt: "2026-05-02T10:00:00.000Z",
          edited: false,
          deletedAt: null,
        },
        {
          id: "5003",
          guildId: "1",
          channelId: "12",
          author: "担当A",
          snippet: "追加された2件目",
          createdAt: "2026-05-02T11:00:00.000Z",
          edited: false,
          deletedAt: null,
        },
      ],
      total: 3,
      nextCursor: "page-3",
      indexLag: false,
    });
    expect(await state.nav.loadMore()).toBe(true);
    const merged = state.nav.snapshot().result;
    expect(merged.kind).toBe("ok");
    if (merged.kind === "ok") {
      expect(merged.hits.map((hit) => hit.id)).toEqual(["5002", "5003"]);
    }

    const staleGate = deferred<SearchOutcome>();
    state.nextOutcome = () => staleGate.promise;
    const staleLoad = state.nav.loadMore();

    state.nextOutcome = async () => ({
      status: "ok",
      hits: [
        {
          id: "5010",
          guildId: "1",
          channelId: "11",
          author: "司会",
          snippet: "割り込んだ検索結果",
          createdAt: "2026-05-03T09:00:00.000Z",
          edited: false,
          deletedAt: null,
        },
      ],
      total: 1,
      nextCursor: null,
      indexLag: false,
    });
    state.nav.updateDraft({ query: "割り込み検索" });
    expect(await state.nav.submit()).toBe(true);

    staleGate.resolve({
      status: "ok",
      hits: [
        {
          id: "5004",
          guildId: "1",
          channelId: "11",
          author: "司会",
          snippet: "遅れた次ページ",
          createdAt: "2026-05-02T12:00:00.000Z",
          edited: false,
          deletedAt: null,
        },
      ],
      total: 3,
      nextCursor: null,
      indexLag: false,
    });
    expect(await staleLoad).toBe(false);
  },
);

Then("投稿はIDごとに1件で保たれ、遅れた次ページ応答は破棄される", ({ search }) => {
  const view = ctx(search).nav.snapshot();
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits.map((hit) => hit.id)).toEqual(["5010"]);
  }
});

When("検索の応答を保留したまま検索を閉じる", ({ search }) => {
  const state = ctx(search);
  const gate = deferred<SearchOutcome>();
  state.nextOutcome = () => gate.promise;
  state.nav.updateDraft({ query: "閉じる直前の検索" });
  state.pending.push({ gate, done: state.nav.submit() });
  state.nav.closeSearch();
});

When("遅れてその応答が届く", async ({ search }) => {
  const held = ctx(search).pending.shift();
  if (!held) throw Error("保留中の要求がありません");
  held.gate.resolve({
    status: "ok",
    hits: [
      {
        id: "5099",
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
  expect(await held.done).toBe(false);
});

Then("通常の会話表示が維持される", ({ search }) => {
  const view = ctx(search).nav.snapshot();
  expect(view.mode).toBe("conversation");
  expect(view.canReturn).toBe(false);
  expect(view.result.kind).toBe("idle");
});

When("結果から開いて強調している投稿が消去または404で見つからないと分かる", ({ search }) => {
  const state = ctx(search);
  state.nav.openHit("1001", 120);
  expect(state.nav.snapshot().highlighted?.messageId).toBe("1001");
  state.nav.removeMessage("1001");
});

Then("強調が解除されて結果一覧から即時に除かれ、残りの項目へフォーカス先が移る", ({ search }) => {
  const view = ctx(search).nav.snapshot();
  expect(view.highlighted).toBeNull();
  expect(view.focusedHitId).toBe("1002");
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits.map((hit) => hit.id)).toEqual(["1002"]);
  }
});

When("最後の1件も消去される", ({ search }) => {
  ctx(search).nav.removeMessage("1002");
});

Then("フォーカス復帰先が検索バーに戻る", ({ search }) => {
  const view = ctx(search).nav.snapshot();
  expect(view.focusedHitId).toBeNull();
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits).toHaveLength(0);
  }
});

function expectDiscarded(nav: SearchNavigation) {
  const view = nav.snapshot();
  expect(view.mode).toBe("conversation");
  expect(view.draft.query).toBe("");
  expect(view.result.kind).toBe("idle");
  expect(view.canReturn).toBe(false);
  expect(view.exportScope).toBeNull();
  expect(view.highlighted).toBeNull();
  expect(view.focusedHitId).toBeNull();
  expect(view.loading).toBe(false);
}

When("検索の応答を保留したままログアウトし、遅れて応答が届く", async ({ search }) => {
  const state = ctx(search);
  const gate = deferred<SearchOutcome>();
  state.nextOutcome = () => gate.promise;
  state.nav.updateDraft({ query: "ログアウト直前" });
  const done = state.nav.submit();
  state.nav.invalidateSession();
  // Nothing may wait for the pending response before it disappears.
  expectDiscarded(state.nav);
  gate.resolve({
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
  expect(await done).toBe(false);
});

Then("保持していた検索条件と結果はすべて消え、応答が届いても復活しない", ({ search }) => {
  expectDiscarded(ctx(search).nav);
});

When("再び検索して401権限喪失の応答を受ける", async ({ search }) => {
  const state = ctx(search);
  state.nextOutcome = async () => ({ status: "unauthorized" });
  state.nav.updateDraft({ query: "権限喪失の確認" });
  expect(await state.nav.submit()).toBe(false);
});

Then("セッション終了が通知され、検索条件と結果は即時に破棄される", ({ search }) => {
  const state = ctx(search);
  expect(state.unauthorizedCount).toBe(1);
  const view = state.nav.snapshot();
  expect(view.mode).toBe("conversation");
  expect(view.draft.query).toBe("");
  expect(view.result.kind).toBe("idle");
  expect(view.canReturn).toBe(false);
  expect(view.exportScope).toBeNull();
});
