import { searchScope } from "../../../../../packages/scope/src/index.js";
import { completionAt, parseSearchInput, searchSettings } from "./query.js";
import { scopeToken, textRoots } from "./scope.js";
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
const methods = [
  ["semantic:", '意味検索　例　semantic:"予算" from:佐藤'],
  ["image:", '画像検索　例　image:"海"'],
] as const;
const options = [
  ["limit:", "上位の件数（1〜100）"],
  ["sort:relevance", "並び順・関連度順"],
  ["sort:newest", "並び順・新しい順"],
  ["sort:oldest", "並び順・古い順"],
] as const;
const filters = [
  ["in:", "場所・検索範囲・サーバー・チャンネル・スレッド"],
  ["from:", "投稿者・送信者"],
  ["after:", "期間の開始日付"],
  ["before:", "期間の終了日付"],
  ["has:attachment", "添付あり"],
  ["ext:", "添付の拡張子"],
  ["file:", "添付ファイル名"],
  ["is:edited", "編集済み"],
  ["is:deleted", "Discordで削除済み"],
  ["id:", "投稿ID"],
  ["history:true", "編集履歴を検索"],
  ["threads:false", "スレッドを除外"],
  ["regex:", "正規表現"],
  ["AND", "すべてに一致"],
  ["OR", "いずれかに一致"],
  ["NOT", "条件を除外"],
] as const;
const values = [
  ["ext:png", "PNG画像"],
  ["ext:jpg", "JPEG画像"],
  ["ext:webp", "WebP画像"],
  ["ext:gif", "GIF画像"],
  ["ext:pdf", "PDF文書"],
  ["ext:mp4", "動画"],
  ["ext:zip", "圧縮ファイル"],
  ["limit:5", "上位5件"],
  ["limit:10", "上位10件"],
  ["limit:20", "上位20件（既定）"],
  ["limit:50", "上位50件"],
  ["limit:100", "上位100件"],
  ["threads:true", "スレッドを含める"],
  ["history:false", "最新版のみ"],
] as const;
function dateChoices(fragment: string) {
  const field = /^(after|before):/i.exec(fragment)?.[0].toLowerCase();
  if (!field) return [];
  const now = new Date();
  const midnight = (day: number) => new Date(now.getFullYear(), now.getMonth(), day).toISOString();
  const day = now.getDate();
  const choices = new Map<string, string>();
  for (const [offset, label] of [
    [day, "今日"],
    [day - 1, "昨日"],
    [day - 7, "7日前"],
    [1, "今月初日"],
    [day - 30, "30日前"],
  ] as const) {
    const key = field + midnight(offset);
    if (!choices.has(key)) choices.set(key, label + " 0時（現地時間）");
  }
  return [...choices.entries()];
}
export function suggestCandidates(guilds: SearchGuild[], input: string): Candidate[] {
  return guilds.flatMap((g) => {
    const guild: Candidate[] = g.name.toLowerCase().includes(input.toLowerCase())
      ? [
          {
            kind: "place",
            key: `${g.id}/`,
            label: g.name,
            affiliation: "サーバー全体",
            selection: { guildId: g.id, nodeId: null },
            nodeKind: "guild",
          },
        ]
      : [];
    const nodes: Candidate[] = g.nodes
      .filter((n) =>
        (input.includes("/") ? g.name + "/" + n.name : n.name)
          .toLowerCase()
          .includes(input.toLowerCase()),
      )
      .map((n) => {
        const parent = g.nodes.find((p) => p.id === n.parentId);
        const category =
          parent?.kind === "channel" ? g.nodes.find((p) => p.id === parent.parentId) : undefined;
        return {
          kind: "place",
          key: `${g.id}/${n.id}`,
          label: n.name,
          affiliation: [g.name, category?.name, parent?.name].filter(Boolean).join(" / "),
          selection: { guildId: g.id, nodeId: n.id },
          nodeKind: n.kind,
        };
      });
    return [...guild, ...nodes];
  });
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
  let authors: { name: string; guildIds: string[] }[] = [];
  let range = completionAt("");
  let listed: string | undefined;
  const removedIds = new Set<string>();
  let sequence = 0;
  let request: SearchRequest | null = null;
  let submittedDraft: SearchDraft | null = null;
  const updateDraft = (patch: Partial<SearchDraft>, locationChanged = false) => {
    const previous = state.draft.query;
    state.draft = { ...state.draft, ...patch };
    if (patch.query !== undefined) {
      const parsed = patch.query ? parseSearchInput(patch.query) : null;
      state.validationError = parsed && !parsed.ok ? parsed.message : null;
      if (patch.roots === undefined && (locationChanged || patch.query !== previous)) {
        try {
          state.draft.roots = textRoots(guilds, patch.query, current.guildId);
        } catch (error) {
          state.draft.roots = [];
          state.validationError = error instanceof Error ? error.message : "範囲を確認してください";
        }
      }
    }
  };
  const reset = (endSession = false) => {
    authors = [];
    if (endSession) removedIds.clear();
    sequence++;
    request = null;
    submittedDraft = null;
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
      reset(true);
      onUnauthorized?.();
      return false;
    }
    if (outcome.status === "ok") {
      const previous = append && state.result.kind === "ok" ? state.result.hits : [];
      const hits = [...previous];
      const seen = new Set(previous.map((hit) => hit.id));
      if (append && outcome.nextCursor === next.cursor) return false;
      for (const hit of outcome.hits)
        if (
          !removedIds.has(hit.id) &&
          !hit.group?.members.some((p) => removedIds.has(p.id)) &&
          !seen.has(hit.id)
        ) {
          seen.add(hit.id);
          hits.push({ ...hit, place: describePlace(guilds, hit.guildId, hit.channelId) });
        }
      state.result = {
        kind: "ok",
        hits,
        total: outcome.total,
        nextCursor: outcome.nextCursor,
        indexLag: outcome.indexLag,
        empty: hits.length === 0 && outcome.nextCursor === null && !outcome.indexLag,
      };
      state.exportScope = {
        draft: next.draft,
        places: next.places,
        includeThreads: next.draft.includeThreads,
      };
    } else {
      if (append && outcome.status !== "rejected") return false;
      const fallback =
        outcome.status === "timeout"
          ? "検索が時間切れになりました。もう一度検索してください。"
          : outcome.status === "unavailable"
            ? "検索サービスに接続できません。もう一度検索してください。"
            : "検索に失敗しました";
      state.result = { kind: outcome.status, message: outcome.reason ?? fallback };
    }
    return true;
  };
  return {
    snapshot: () => structuredClone(state),
    setGuilds: (updated) => {
      guilds = updated;
      if (state.result.kind === "ok")
        state.result.hits = state.result.hits.map((hit) => ({
          ...hit,
          place: describePlace(guilds, hit.guildId, hit.channelId),
        }));
    },
    setCurrentLocation: (guildId, nodeId) => {
      if (guildId === current.guildId && nodeId === current.nodeId) return;
      state.mode = "conversation";
      current = { guildId, nodeId };
      updateDraft({ query: state.draft.query }, true);
    },
    updateDraft,
    setAuthors: (values) => {
      authors = values.map((value) =>
        typeof value === "string" ? { name: value, guildIds: [] } : value,
      );
    },
    openCandidates: (input, caret = input.length) => {
      // Rebuilding the list for the same input must not move the reader's choice.
      const { open, items, activeIndex } = state.candidates;
      const chosen = open && input === listed ? items[activeIndex]?.key : undefined;
      listed = input;
      range = completionAt(input, caret);
      const { start, end, fragment } = range;
      const prefix = input.slice(0, start);
      const used = searchSettings(prefix + input.slice(end));
      const vector = used.has("image:") || used.has("semantic:");
      const scope = /^in:/i.test(fragment);
      const needle = fragment.toLowerCase();
      const choices = [
        ...(vector ? options : methods),
        ...filters,
        ...values,
        ...dateChoices(fragment),
      ];
      const filterItems = choices
        .filter(([key, description]) => {
          if (used.has(key.split(":")[0] + ":")) return false;
          if (vector && key.startsWith("history:")) return false;
          if (
            values.some(([v]) => v === key) &&
            (!needle.includes(":") || (!vector && key.startsWith("limit:")))
          )
            return false;
          if (scope || (key === needle && key.endsWith(":"))) return false;
          return (
            key.toLowerCase().startsWith(needle) || description.split("　")[0]?.includes(fragment)
          );
        })
        .map(([label, description]) => ({
          kind: "filter" as const,
          label,
          description,
          key: "filter/" + label,
        }));
      const authorItems = fragment.toLowerCase().startsWith("from:")
        ? authors
            .filter((author) => author.name.toLowerCase().includes(fragment.slice(5).toLowerCase()))
            .map((author) => ({
              kind: "author" as const,
              key: `author/${author.name}`,
              label: author.name,
              affiliation: [
                ...author.guildIds.map((id) => guilds.find((g) => g.id === id)?.name ?? id),
                "ID不明",
              ].join(" / "),
            }))
        : [];
      const places = scope
        ? suggestCandidates(guilds, fragment.slice(3).replace(/^"/, ""))
        : fragment.includes(":") || !fragment
          ? []
          : suggestCandidates(guilds, fragment);
      state.draft.query = input;
      state.candidates = {
        open: true,
        items: [...authorItems, ...places, ...filterItems],
        activeIndex: 0,
      };
      const kept = state.candidates.items.findIndex((item) => item.key === chosen);
      if (kept > 0) state.candidates.activeIndex = kept;
    },
    moveCandidate: (delta) => {
      const c = state.candidates;
      if (c.items.length) c.activeIndex = (c.activeIndex + delta + c.items.length) % c.items.length;
    },
    selectCandidate: (index = state.candidates.activeIndex) => {
      const c = state.candidates.items[index];
      const { start, end, fragment } = range;
      const prefix = state.draft.query.slice(0, start);
      const suffix = state.draft.query.slice(end);
      let caret = start;
      const insert = (value: string, inside = false) => {
        const next = prefix + value;
        const space = next.endsWith(" ") && suffix.startsWith(" ");
        updateDraft({ query: next + (space ? suffix.slice(1) : suffix) });
        caret = next.length - (inside ? 1 : 0);
      };
      if (c?.kind === "place") {
        const before = prefix + suffix;
        let existing: ReturnType<typeof textRoots>;
        try {
          existing = textRoots(guilds, before, current.guildId);
        } catch {
          return;
        }
        const roots =
          existing ??
          (/^in:/i.test(fragment) ? [] : [{ guildId: current.guildId, nodeId: current.nodeId }]);
        const added = existing ? [] : [...roots];
        if (
          !roots.some((r) => r.guildId === c.selection.guildId && r.nodeId === c.selection.nodeId)
        )
          added.push(c.selection);
        insert(added.map((r) => scopeToken(guilds, r) + " ").join(""));
      }
      if (c?.kind === "filter" || c?.kind === "author") {
        const value =
          c.kind === "author"
            ? `from:${/[\s()"\\]/.test(c.label) ? JSON.stringify(c.label) : c.label} `
            : methods.some(([key]) => key === c.label)
              ? c.label + '""'
              : `${c.label}${c.label.endsWith(":") ? "" : " "}`;
        insert(value, value.endsWith('""'));
      }
      state.candidates.open = false;
      return caret;
    },
    closeCandidates: () => {
      state.candidates.open = false;
    },
    submit: async () => {
      sequence++;
      request = null;
      state.loading = false;
      state.exportScope = null;
      state.result = { kind: "idle" };
      const draft = structuredClone(state.draft);
      try {
        const roots = textRoots(guilds, draft.query, current.guildId);
        if (roots) draft.roots = roots;
      } catch (error) {
        state.validationError = error instanceof Error ? error.message : "範囲を確認してください";
        return false;
      }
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
      draft.roots = structuredClone(roots);
      state.draft.roots = structuredClone(roots);
      submittedDraft = structuredClone(state.draft);
      request = { draft, places: scope.places, cursor: null };
      state.scrollTop = 0;
      state.focusedHitId = null;
      state.mode = "results";
      state.canReturn = true;
      state.highlighted = null;
      return execute(request, false);
    },
    loadMore: async () => {
      if (!request || state.result.kind !== "ok" || !state.result.nextCursor || state.loading)
        return false;
      const last = state.result.hits.at(-1);
      const anchorId = last?.group?.members.at(-1)?.id ?? last?.id;
      return execute(
        { ...request, cursor: state.result.nextCursor, ...(anchorId ? { anchorId } : {}) },
        true,
      );
    },
    openHit: (hitId, scrollTop, memberId) => {
      if (state.result.kind !== "ok") return null;
      const hit = state.result.hits.find((h) => h.id === hitId);
      if (!hit) return null;
      const messageId = hit.group
        ? hit.group.members.find((p) =>
            memberId ? p.id === memberId : hit.group?.matchedIds.includes(p.id),
          )?.id
        : hit.id;
      if (!messageId) return null;
      const target = { guildId: hit.guildId, channelId: hit.channelId, messageId };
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
      authors = [];
      state.candidates = { open: false, items: [], activeIndex: 0 };
      if (submittedDraft) {
        state.draft = structuredClone(submittedDraft);
        updateDraft({ query: state.draft.query });
      }
      return { scrollTop: state.scrollTop, focusedHitId: state.focusedHitId };
    },
    removeMessage: (id) => {
      removedIds.add(id);
      authors = [];
      state.candidates.items = state.candidates.items.filter((item) => item.kind !== "author");
      state.candidates.activeIndex = Math.min(
        state.candidates.activeIndex,
        Math.max(0, state.candidates.items.length - 1),
      );
      if (state.highlighted?.messageId === id) state.highlighted = null;
      if (state.result.kind === "ok") {
        const hits = state.result.hits.filter(
          (h) => h.id !== id && !h.group?.members.some((p) => p.id === id),
        );
        state.result = {
          ...state.result,
          hits,
          empty: !hits.length && state.result.nextCursor === null && !state.result.indexLag,
        };
        if (state.focusedHitId && !hits.some((h) => h.id === state.focusedHitId))
          state.focusedHitId = hits[0]?.id ?? null;
      }
    },
    closeSearch: () => reset(),
    invalidateSession: () => reset(true),
  };
};
