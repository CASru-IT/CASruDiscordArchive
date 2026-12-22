import type { Channel, Guild } from "@casru/api-client";
import { expect, it, vi } from "vitest";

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
      channel("13", "音響班", "thread", "11"),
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

it("既定は現在チャンネルと配下スレッドを検索し、空の範囲で全体へ広げない", async () => {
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
  expect(search).toHaveBeenCalledTimes(1);
  expect(
    search.mock.calls[0]?.[0].places
      .map((p: { guildId: string; channelId: string }) => `${p.guildId}/${p.channelId}`)
      .sort(),
  ).toEqual(["1/11", "1/12", "1/13"]);

  nav.updateDraft({ roots: [] });
  expect(await nav.submit()).toBe(false);
  expect(search).toHaveBeenCalledTimes(1);
  expect(nav.snapshot().validationError).toBeTruthy();
});

it("スレッド除外でも明示選択したスレッドだけは残す", async () => {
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

  nav.updateDraft({
    query: "学祭",
    includeThreads: false,
    roots: [
      { guildId: "1", nodeId: "11" },
      { guildId: "1", nodeId: "12" },
    ],
  });
  expect(await nav.submit()).toBe(true);
  expect(
    search.mock.calls[0]?.[0].places
      .map((p: { guildId: string; channelId: string }) => `${p.guildId}/${p.channelId}`)
      .sort(),
  ).toEqual(["1/11", "1/12"]);
});

it("候補を矢印で移動してEnterで選択し、Escapeで閉じられる", async () => {
  const { createSearchNavigation } = await loadNavigation();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: vi.fn() },
  });

  nav.openCandidates("雑談");
  const initial = nav.snapshot().candidates;
  expect(initial.open).toBe(true);
  expect(initial.items.length).toBeGreaterThanOrEqual(2);
  expect(initial.activeIndex).toBe(0);

  nav.moveCandidate(1);
  expect(nav.snapshot().candidates.activeIndex).toBe(1);
  nav.moveCandidate(-1);
  expect(nav.snapshot().candidates.activeIndex).toBe(0);

  nav.selectCandidate();
  expect(nav.snapshot().candidates.open).toBe(false);
  expect(nav.snapshot().draft.roots?.length).toBeGreaterThanOrEqual(1);

  nav.openCandidates("雑談");
  nav.closeCandidates();
  expect(nav.snapshot().candidates.open).toBe(false);
});

it("不正なメッセージIDは送信前に止め、正規表現の制限判定はゲートウェイ応答へ委ねる", async () => {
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
  expect(search).not.toHaveBeenCalled();

  nav.updateDraft({ messageId: undefined, mode: "regex", query: "(a+)+" });
  expect(await nav.submit()).toBe(true);
  expect(search).toHaveBeenCalledTimes(1);
  expect(nav.snapshot().result).toEqual({
    kind: "rejected",
    message: "正規表現の上限を超えています",
  });
});

it("次ページ読み込みで同じ投稿IDを重複させず、最後の1件が消えたらフォーカス先を戻す", async () => {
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
    id: "7002",
    guildId: "1",
    channelId: "12",
    author: "司会",
    snippet: "2件目",
    createdAt: "2026-05-01T09:05:00.000Z",
    edited: false,
    deletedAt: null,
  };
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
  const view = nav.snapshot();
  expect(view.result.kind).toBe("ok");
  if (view.result.kind === "ok") {
    expect(view.result.hits.map((h) => h.id)).toEqual(["7001", "7002"]);
  }

  nav.openHit("7002", 200);
  nav.returnToResults();
  nav.removeMessage("7002");
  expect(nav.snapshot().focusedHitId).toBe("7001");
  nav.removeMessage("7001");
  expect(nav.snapshot().focusedHitId).toBeNull();
});

it("401応答を受けたら即時に検索情報を破棄し、親欠落スレッドでも所属ラベルを解決できる", async () => {
  const { createSearchNavigation, describePlace } = await loadNavigation();
  const orphan = describePlace(guilds, "1", "19");
  expect(orphan).toMatchObject({
    guildId: "1",
    guildName: "サーバーA",
    channelId: "19",
    channelName: "孤立スレッド",
    parentChannelName: null,
  });

  const onUnauthorized = vi.fn();
  const nav = createSearchNavigation({
    guilds,
    current: { guildId: "1", nodeId: "11" },
    gateway: { search: vi.fn().mockResolvedValue({ status: "unauthorized" }) },
    onUnauthorized,
  });
  nav.updateDraft({ query: "機密" });
  await nav.submit();
  expect(onUnauthorized).toHaveBeenCalledTimes(1);
  expect(nav.snapshot().draft.query).toBe("");
  expect(nav.snapshot().result.kind).toBe("idle");
});
