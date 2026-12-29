import { type CapturePlace, type Guild, type Selection, searchScope } from "@casru/scope";
import type { ConfirmedSearch, ExporterModule, ExportOutcome, ExportView } from "./contract.js";

function label(place: CapturePlace, guilds: Guild[]): string {
  const guild = guilds.find((item) => item.id === place.guildId);
  if (!guild) return `${place.guildId} / ${place.channelId}`;
  const names: string[] = [];
  const visited = new Set<string>();
  let id: string | null = place.channelId;
  while (id !== null && !visited.has(id)) {
    visited.add(id);
    const node = guild.nodes.find((item) => item.id === id);
    if (!node) {
      names.unshift(id);
      break;
    }
    names.unshift(node.name);
    id = node.parentId;
  }
  return [guild.name, ...names].join(" / ");
}

function resultFor(outcome: ExportOutcome): ExportView["result"] {
  if (outcome.status === "saved") {
    if (outcome.missingFiles.length || outcome.indexPending) {
      const labels = {
        oversize: "サイズ超過",
        pending: "保存待ち",
        excluded: "保存対象外",
        failed: "保存失敗",
        interrupted: "保存中断",
        full: "容量不足",
        missing: "ファイルなし",
      } as const;
      const reasons = [...new Set(outcome.missingFiles.map((file) => labels[file.status]))].join(
        "、",
      );
      return {
        kind: "partial",
        message: `${outcome.missingFiles.length ? `未保存の添付 ${outcome.missingFiles.length}件（${reasons}）。` : ""}${outcome.indexPending ? "索引の反映待ちがあります。" : ""}`,
      };
    }
    return { kind: "complete", message: "保存しました" };
  }
  if (outcome.status === "unverified")
    return {
      kind: "unverified",
      message: "欠損の有無は不明です。ZIP内のmanifest.jsonで確認してください",
    };
  const message =
    outcome.status === "interrupted"
      ? "書き出しが中断されました"
      : outcome.status === "unknown"
        ? "対象の場所を確認してください"
        : "通信できませんでした";
  return { kind: "failed", message };
}

export const createExporter: ExporterModule["createExporter"] = ({
  guilds,
  gateway,
  onUnauthorized,
}) => {
  let selection: Selection[] = [];
  let search: ConfirmedSearch | null = null;
  let source: ExportView["source"] = "places";
  let pending: AbortController | null = null;
  let result: ExportView["result"] = null;
  function resetSource() {
    const previous = pending;
    pending = null;
    search = null;
    source = "places";
    result = null;
    previous?.abort();
  }
  function invalidateSession() {
    selection = [];
    resetSource();
  }
  function snapshot(): ExportView {
    const all = guilds();
    const resolved = searchScope(all, selection);
    const places = source === "search" ? (search?.places ?? []) : resolved.places;
    const problem =
      (source === "places" && resolved.unknown.length) || !places.length
        ? "対象の範囲を選び直してください"
        : null;
    return {
      source,
      selection: source === "search" ? [] : structuredClone(selection),
      places: places.map((place) => ({ ...place, label: label(place, all) })),
      problem,
      caution:
        source === "search" && search?.vector
          ? (search.indexPending ? "反映待ちがあります。" : "") +
            "同じ条件で再検索し、結果に含まれる投稿の全版とすべての保存済み添付を書き出します。"
          : source === "search" && search?.indexPending
            ? "索引の反映待ちのため検索に出ない投稿があります"
            : null,
      pending: pending !== null,
      result: result ? { ...result } : null,
    };
  }
  return {
    snapshot,
    toggle(guildId, nodeId) {
      if (pending) return;
      if (source === "search") selection = [];
      resetSource();
      const exists = selection.some((item) => item.guildId === guildId && item.nodeId === nodeId);
      selection = exists
        ? selection.filter((item) => item.guildId !== guildId || item.nodeId !== nodeId)
        : [...selection, { guildId, nodeId }];
    },
    chooseSearch(value) {
      if (!pending) {
        search = structuredClone(value);
        source = "search";
        result = null;
      }
    },
    choosePlaces() {
      if (!pending) resetSource();
    },
    clearSearch() {
      if (source === "search") resetSource();
    },
    async start() {
      if (pending || snapshot().problem) return false;
      const request =
        source === "search" && search
          ? {
              kind: "search" as const,
              selection: search.selection,
              condition: search.condition,
              ...(search.vector ? { vector: search.vector } : {}),
              places: search.places,
              includeThreads: search.includeThreads,
              includeHistory: search.includeHistory,
            }
          : { kind: "places" as const, selection };
      const controller = new AbortController();
      pending = controller;
      result = null;
      let outcome: ExportOutcome;
      try {
        outcome = await gateway(structuredClone(request), controller.signal);
      } catch {
        outcome = { status: "unavailable" };
      }
      if (pending !== controller) return false;
      if (outcome.status === "unauthorized") {
        invalidateSession();
        onUnauthorized();
        return false;
      }
      pending = null;
      result = resultFor(outcome);
      return true;
    },
    invalidateSession,
  };
};
