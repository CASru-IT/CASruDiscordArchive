import type { Guild, JobRequest } from "@casru/api-client";
import { coverage } from "@casru/backfill";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  type PolicyChange,
  type VectorJob,
  type VectorPolicy,
  type VectorUpdate,
} from "../../client";
import { decimalInteger } from "../../components/numericInput";
import { useToast } from "../../components/Toast";
import { createRequestScope } from "../../requestScope";

type Selection = JobRequest["selection"];
type Operation = "build" | "resume" | "repair";
export function useVectors(guilds: Guild[], active: boolean, fail: (e: unknown) => void) {
  const [automatic, setAutomatic] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const needsSettings = useRef(true);
  const [policies, setPolicies] = useState<VectorPolicy[]>([]);
  const [manual, setManual] = useState<Selection>([]);
  const [limited, setLimited] = useState(false);
  const [count, setCount] = useState("100");
  const [jobs, setJobs] = useState<VectorJob[]>([]);
  const [updates, setUpdates] = useState<VectorUpdate[]>([]);
  const [busy, setBusy] = useState<string>();
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState(false);
  const [scope, reload] = useState(createRequestScope);
  const [retry, setRetry] = useState<{ key: string; input: JobRequest }>();
  const lock = useRef(false);
  const alive = useRef(false);
  const notify = useToast();
  const visible = active;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function refresh() {
    scope.invalidate();
    reload(createRequestScope());
  }
  useEffect(() => {
    const current = scope.track();
    if (!visible) {
      if (!needsSettings.current) return;
      // The channel list also shows automatic updates outside the settings panel.
      void Promise.all([api.vectorUpdates(), api.vectorPolicies()]).then(
        ([settings, policy]) => {
          if (!current()) return;
          setUpdates(settings);
          setPolicies(policy);
          needsSettings.current = false;
          setSettingsLoaded(true);
        },
        (error) => {
          if (current() && error instanceof ApiError && error.status === 401) fail(error);
        },
      );
      return () => {
        scope.invalidate();
      };
    }
    let timer: number;
    async function poll() {
      let interval = 5000;
      try {
        const [list, settings, policy] = await Promise.all([
          api.vectorJobs(),
          api.vectorUpdates(),
          api.vectorPolicies(),
        ]);
        if (!current()) return;
        setJobs(list);
        setUpdates(settings);
        setPolicies(policy);
        needsSettings.current = false;
        setSettingsLoaded(true);
        setProblem(false);
        setReady(true);
        if (list.some((j) => j.state === "queued" || j.state === "running")) interval = 1000;
      } catch (e) {
        if (!current()) return;
        if (e instanceof ApiError && e.status === 401) {
          fail(e);
          return;
        }
        setProblem(true);
      }
      timer = window.setTimeout(poll, interval);
    }
    void poll();
    return () => {
      scope.invalidate();
      window.clearTimeout(timer);
    };
  }, [visible, fail, scope]);

  const selection = manual;
  const tree = new Map<string, NonNullable<ReturnType<typeof coverage>>>();
  let total = 0;
  for (const g of guilds) {
    const roots = selection.filter((s) => s.guildId === g.id);
    if (!roots.length) continue;
    const group = coverage(g, roots);
    if (!group) continue;
    tree.set(g.id, group);
    total += g.nodes.filter(
      (n) => n.kind !== "category" && (group.selected.has(n.id) || group.inherited.has(n.id)),
    ).length;
  }
  function select(items: Selection) {
    if (lock.current) return;
    setManual(items);
    setRetry(undefined);
  }
  function toggle(guildId: string, nodeId: string | null) {
    const keep = selection.filter((s) => s.guildId !== guildId || s.nodeId !== nodeId);
    select(keep.length === selection.length ? [...selection, { guildId, nodeId }] : keep);
  }
  const limit = limited ? decimalInteger(count) : null;
  const error =
    limited && (!limit || !Number.isSafeInteger(limit) || limit < 1)
      ? "1以上の整数を入力してください。"
      : "";
  async function configure(change: PolicyChange) {
    if (lock.current || !ready || problem) return;
    lock.current = true;
    setBusy("policy");
    scope.invalidate();
    try {
      await api.configureVectors(change);
      needsSettings.current = true;
      if (alive.current) setReady(false);
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.status === 401) fail(e);
      else notify("自動構築の設定を保存できませんでした");
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(undefined);
        refresh();
      }
    }
  }
  async function run(action: Operation, job?: VectorJob) {
    if (lock.current || (!job && (!total || (!automatic && error)))) return;
    const key = job?.id ?? action;

    const input =
      retry?.key === key
        ? retry.input
        : {
            requestId: crypto.randomUUID(),
            selection: job
              ? job.targets
                  .filter((t) => t.missing > 0)
                  .map((t) => ({ guildId: t.guildId, nodeId: t.channelId }))
              : selection,
            limit: job ? null : limit,
          };
    lock.current = true;
    setBusy(key);
    try {
      if (action === "resume" && job) await api.resumeVectors(job.id);
      else await api.buildVectors(input);
      if (!alive.current) return;
      if (action !== "resume") {
        setRetry(undefined);
        if (!job) setManual([]);
      }
      notify(action === "resume" ? "構築を再開しました" : "構築を受け付けました");
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.status === 401) {
        fail(e);
        return;
      }
      if (e instanceof ApiError && e.status === 503) notify("容量に余裕ができてからお試しください");
      else if (e instanceof ApiError && e.status === 409)
        notify("状態が変わりました。履歴を確認してください");
      else if (action !== "resume" && (!(e instanceof ApiError) || e.status >= 500)) {
        setRetry({ key, input });
        notify("応答がありません。同じ依頼を再送できます");
      } else notify("操作を完了できませんでした。対象と接続を確認してください");
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(undefined);
        refresh();
      }
    }
  }
  return {
    active,
    automatic,
    policies,
    settingsLoaded,
    configure,
    setAutomatic,
    tree,
    total,
    toggle,
    clear: () => select([]),
    busy,
    ready,
    problem,
    updates,
    jobs,
    run,
    refresh,
    limited,
    count,
    error,
    retry: retry?.key,
    changeLimit: (on: boolean) => {
      setRetry(undefined);
      setLimited(on);
    },
    changeCount: (value: string) => {
      setRetry(undefined);
      setCount(value);
    },
  };
}
