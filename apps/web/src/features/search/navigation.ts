import { searchScope } from "../../../../../packages/scope/src/index.js";
import { parseSearchInput } from "./query.js";
import type {
  Candidate,
  PlaceInfo,
  SearchDraft,
  SearchGuild,
  SearchNavigationModule,
  SearchOutcome,
  SearchRequest,
  SearchViewState,
} from "./types.js";

export function describePlace(
  guilds: SearchGuild[],
  guildId: string,
  channelId: string,
): PlaceInfo | null {
  const guild = guilds.find((g) => g.id === guildId);
  const node = guild?.nodes.find((n) => n.id === channelId);
  if (!guild || !node || node.kind === "category") return null;
  const parent = guild.nodes.find((n) => n.id === node.parentId);
  const category =
    node.kind === "thread" ? guild.nodes.find((n) => n.id === parent?.parentId) : parent;
  const categoryName = category?.kind === "category" ? category.name : null;
  const parentChannelName = node.kind === "thread" ? (parent?.name ?? null) : null;
  return {
    guildId,
    guildName: guild.name,
    channelId,
    channelName: node.name,
    kind: node.kind,
    categoryName,
    parentChannelName,
    breadcrumb: [guild.name, categoryName, parentChannelName, node.name]
      .filter(Boolean)
      .join(" / "),
  };
}
export function suggestCandidates(guilds: SearchGuild[], input: string): Candidate[] {
  return guilds.flatMap((g) =>
    g.nodes
      .filter((n) => n.name.includes(input))
      .map((n) => {
        const parent = g.nodes.find((p) => p.id === n.parentId);
        return {
          kind: "place" as const,
          key: `${g.id}/${n.id}`,
          label: n.name,
          affiliation: [g.name, parent?.name].filter(Boolean).join(" / "),
          selection: { guildId: g.id, nodeId: n.id },
          nodeKind: n.kind,
        };
      }),
  );
}
export const createSearchNavigation: SearchNavigationModule["createSearchNavigation"] = ({
  guilds,
  current,
  gateway,
  onUnauthorized,
}) => {
  const initialDraft = (): SearchDraft => ({
    query: "",
    mode: "plain",
    history: false,
    includeThreads: true,
    roots: null,
  });
  let state: SearchViewState = {
    mode: "conversation",
    draft: initialDraft(),
    validationError: null,
    candidates: { open: false, items: [], activeIndex: 0 },
    loading: false,
    result: { kind: "idle" },
    scrollTop: 0,
    focusedHitId: null,
    highlighted: null,
    canReturn: false,
    exportScope: null,
  };
  let sequence = 0;
  let request: SearchRequest | null = null;
  const reset = () => {
    sequence++;
    request = null;
    state = {
      ...state,
      mode: "conversation",
      draft: initialDraft(),
      validationError: null,
      candidates: { open: false, items: [], activeIndex: 0 },
      loading: false,
      result: { kind: "idle" },
      scrollTop: 0,
      focusedHitId: null,
      highlighted: null,
      canReturn: false,
      exportScope: null,
    };
  };
  const execute = async (next: SearchRequest, append: boolean) => {
    const id = ++sequence;
    state.loading = true;
    let outcome: SearchOutcome;
    try {
      outcome = await gateway.search(next);
    } catch {
      outcome = { status: "unavailable" as const, reason: "検索サービスに接続できません" };
    }
    if (id !== sequence) return false;
    state.loading = false;
    if (outcome.status === "unauthorized") {
      reset();
      onUnauthorized?.();
      return false;
    }
    if (outcome.status === "ok") {
      const previous = append && state.result.kind === "ok" ? state.result.hits : [];
      const hits = [...previous];
      for (const hit of outcome.hits)
        if (!hits.some((h) => h.id === hit.id))
          hits.push({ ...hit, place: describePlace(guilds, hit.guildId, hit.channelId) });
      state.result = {
        kind: "ok",
        hits,
        total: outcome.total,
        nextCursor: outcome.nextCursor,
        indexLag: outcome.indexLag,
        empty: hits.length === 0,
      };
    } else state.result = { kind: outcome.status, message: outcome.reason ?? "検索に失敗しました" };
    return true;
  };
  return {
    snapshot: () => structuredClone(state),
    setCurrentLocation: (guildId, nodeId) => {
      if (guildId !== current.guildId || nodeId !== current.nodeId) state.mode = "conversation";
      current = { guildId, nodeId };
    },
    updateDraft: (patch) => {
      state.draft = { ...state.draft, ...patch };
    },
    openCandidates: (input) => {
      state.candidates = { open: true, items: suggestCandidates(guilds, input), activeIndex: 0 };
    },
    moveCandidate: (delta) => {
      const c = state.candidates;
      if (c.items.length) c.activeIndex = (c.activeIndex + delta + c.items.length) % c.items.length;
    },
    selectCandidate: () => {
      const c = state.candidates.items[state.candidates.activeIndex];
      if (c?.kind === "place") {
        const roots = state.draft.roots ?? [];
        if (
          !roots.some((r) => r.guildId === c.selection.guildId && r.nodeId === c.selection.nodeId)
        )
          state.draft.roots = [...roots, c.selection];
      }
      state.candidates.open = false;
    },
    closeCandidates: () => {
      state.candidates.open = false;
    },
    submit: async () => {
      const draft = structuredClone(state.draft);
      const parsed = draft.query ? parseSearchInput(draft.query) : null;
      if (parsed && !parsed.ok) {
        state.validationError = parsed.message;
        return false;
      }
      if (parsed?.ok) {
        draft.history ||= parsed.history;
        draft.includeThreads &&= parsed.includeThreads;
      }
      const roots = draft.roots ?? [{ guildId: current.guildId, nodeId: current.nodeId }];
      const scope = searchScope(guilds, roots, { includeThreads: draft.includeThreads });
      const error = scope.unknown.length
        ? "検索範囲が見つかりません"
        : !scope.places.length
          ? "検索範囲を選択してください"
          : draft.from && draft.to && draft.from > draft.to
            ? "日時の開始と終了を確認してください"
            : draft.messageId && !/^\d+$/.test(draft.messageId)
              ? "メッセージIDは数字で入力してください"
              : null;
      state.validationError = error;
      if (error) return false;
      request = { draft, places: scope.places, cursor: null };
      state.exportScope = { draft, places: scope.places, includeThreads: draft.includeThreads };
      state.mode = "results";
      state.canReturn = true;
      state.highlighted = null;
      return execute(request, false);
    },
    loadMore: async () => {
      if (!request || state.result.kind !== "ok" || !state.result.nextCursor || state.loading)
        return false;
      return execute({ ...request, cursor: state.result.nextCursor }, true);
    },
    openHit: (hitId, scrollTop) => {
      if (state.result.kind !== "ok") return null;
      const hit = state.result.hits.find((h) => h.id === hitId);
      if (!hit) return null;
      const target = { guildId: hit.guildId, channelId: hit.channelId, messageId: hit.id };
      state.mode = "conversation";
      state.highlighted = target;
      state.scrollTop = scrollTop;
      state.focusedHitId = hitId;
      state.canReturn = true;
      return target;
    },
    returnToResults: () => {
      if (!state.canReturn) return null;
      state.mode = "results";
      return { scrollTop: state.scrollTop, focusedHitId: state.focusedHitId };
    },
    removeMessage: (id) => {
      if (state.highlighted?.messageId === id) state.highlighted = null;
      if (state.result.kind === "ok") {
        const hits = state.result.hits.filter((h) => h.id !== id);
        state.result = { ...state.result, hits, empty: !hits.length };
        if (state.focusedHitId === id) state.focusedHitId = hits[0]?.id ?? null;
      }
    },
    closeSearch: reset,
    invalidateSession: reset,
  };
};
