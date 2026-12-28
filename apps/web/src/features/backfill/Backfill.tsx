import type { Guild, JobRequest } from "@casru/api-client";
import { coverage } from "@casru/backfill";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { ApiError, api } from "../../client";
import { decimalInteger } from "../../components/numericInput";
import { useToast } from "../../components/Toast";
import { createRequestScope } from "../../requestScope";
import { useProgress } from "./useProgress";
import { useVectors } from "./useVectors";

type Props = {
  guilds: Guild[];
  open: boolean;
  refresh: (keepError?: boolean) => Promise<void>;
  fail: (e: unknown) => void;
};
type Selection = JobRequest["selection"];
type Draft = { selection: Selection; limited: boolean; count: string; retry?: JobRequest };
const initial: Draft = { selection: [], limited: false, count: "100" };

function useManagement({ guilds, open, fail, refresh }: Props) {
  const [mode, setMode] = useState<"manual" | "vectors" | "settings">("settings");
  const manual = mode === "manual";
  const vectors = useVectors(guilds, mode === "vectors", open, fail);
  function setManual(enabled: boolean) {
    setMode(enabled ? "manual" : "settings");
  }
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState<string>();
  const [scope] = useState(createRequestScope);
  useEffect(() => scope.invalidate, [scope]);
  const visible = open && manual;
  const progress = useProgress(visible, refresh, fail);
  const notify = useToast();
  const { selection, limited, count, retry } = draft;
  const limit = limited ? decimalInteger(count) : null;
  const error =
    limited && (limit === null || !Number.isSafeInteger(limit) || limit < 1)
      ? "1以上の整数を入力してください。"
      : "";
  const summary = useMemo(() => {
    const tree = new Map<string, NonNullable<ReturnType<typeof coverage>>>();
    let total = 0,
      allowed = 0;
    for (const guild of guilds) {
      const roots = selection.filter((s) => s.guildId === guild.id);
      const group = coverage(guild, roots);
      if (!group) continue;
      tree.set(guild.id, group);
      for (const n of guild.nodes) {
        if (n.kind === "category" || (!group.selected.has(n.id) && !group.inherited.has(n.id)))
          continue;
        total++;
        if (n.decision === "included") allowed++;
      }
    }
    return { tree, total, allowed };
  }, [selection, guilds]);
  function edit(change: Partial<Pick<Draft, "selection" | "count" | "limited">>) {
    if (!busy) setDraft({ selection, limited, count, ...change });
  }
  function toggle(guildId: string, nodeId: string | null) {
    const matches = (s: Selection[number]) => s.guildId === guildId && s.nodeId === nodeId;
    edit({
      selection: selection.some(matches)
        ? selection.filter((s) => !matches(s))
        : [...selection, { guildId, nodeId }],
    });
  }
  const canSend = !busy && !error && summary.total > 0;
  async function run(resume?: string) {
    if (busy || (!resume && !canSend)) return;
    const current = scope.track();
    const input = retry ?? { requestId: crypto.randomUUID(), selection, limit };
    setBusy(resume ?? "new");
    try {
      const { id } = await (resume ? api.resume(resume) : api.requestJob(input));
      if (!current()) return;
      if (!resume) setDraft({ limited, count, selection: [] });
      progress.reload(id);
      notify(resume ? "取得を再開しました" : "手動取得を受け付けました");
    } catch (e) {
      if (!current()) return;
      if (e instanceof ApiError && e.status === 401) {
        fail(e);
        return;
      }
      if (e instanceof ApiError && e.status === 503) {
        notify("容量不足のため手動取得を停止しています");
      } else if (!resume && (!(e instanceof ApiError) || e.status >= 500)) {
        setDraft({ ...draft, retry: input });
        notify("応答を受け取れませんでした。同じ依頼を再送できます");
      } else {
        progress.reload();
        notify(
          e instanceof ApiError && e.status === 409
            ? "状態が変わりました。進捗を確認してください"
            : "依頼を確認できませんでした",
        );
      }
    } finally {
      if (current()) setBusy(undefined);
    }
  }
  return {
    manual,
    vectors,
    showVectors: () => setMode("vectors"),
    setManual,
    visible,
    progress,
    guilds,
    summary,
    draft,
    edit,
    toggle,
    busy,
    run,
    error,
    canSend,
  };
}

const Context = createContext<ReturnType<typeof useManagement> | null>(null);
export function BackfillProvider({ children, ...props }: Props & { children: ReactNode }) {
  const value = useManagement(props);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useBackfill() {
  const state = useContext(Context);
  if (!state) throw Error("管理画面の範囲外です");
  return state;
}
