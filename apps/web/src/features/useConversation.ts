import type { Channel, Erasure, Message } from "@casru/api-client";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api, missingRecord } from "../client";
import { useToast } from "../components/Toast";
import { createRequestScope } from "../requestScope";
import { useBackfill } from "./backfill/Backfill";
import { adjacent, refreshRange, reloadBackfill } from "./conversationRange";

function removalNotice(result: Erasure | null) {
  if (!result) return missingRecord;
  const label = result.blocked ? "削除し、再取得を禁止しました" : "保存した投稿を削除しました";
  return result.pending ? `${label}（添付の消去待ち ${result.pending} 件）` : label;
}
function withoutRemoved(rows: Message[], removed: Set<string>) {
  if (!removed.size) return rows;
  return rows
    .filter((row) => !removed.has(row.id))
    .map((row) =>
      row.referenceTarget && removed.has(row.referenceTarget.id)
        ? { ...row, referenceTarget: null }
        : row,
    );
}

export function useConversation(
  guildId: string,
  node: Channel,
  fail: (error: unknown) => void,
  around?: string,
  missing?: (id: string) => void,
  reading?: () => string | undefined,
) {
  const [window, setWindow] = useState<{
    rows: Message[] | undefined;
    before: boolean;
    after: boolean;
    generation: number;
  }>({ rows: undefined, before: false, after: false, generation: 0 });
  const [readFailed, setReadFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [selection] = useState(createRequestScope);
  const {
    progress: { version },
  } = useBackfill();
  const omissions = useRef(new Set<string>());
  const notify = useToast();
  const { id, kind } = node;
  const erasing = useRef(false);
  const stale = useRef(false);
  const [erased, setErased] = useState(0);
  const [reads] = useState(createRequestScope);
  const load = useCallback(
    async (previousRows?: Message[]) => {
      if (erasing.current) {
        stale.current = true;
        return true;
      }
      setReadFailed(false);
      reads.invalidate();
      const current = reads.track();
      const removed = new Set<string>();
      omissions.current = removed;
      let requested = around;
      try {
        const data = await api.messages(guildId, id, around);
        if (!current()) return true;
        const refilled = previousRows
          ? await reloadBackfill(
              previousRows,
              data,
              around,
              async (anchor) => {
                if (!current()) throw new Error("取得先が変わりました");
                requested = anchor;
                return api.messages(guildId, id, anchor);
              },
              reading,
            )
          : undefined;
        if (!current()) return true;
        // Keep the row of a deletion still waiting for its answer; read again once it arrives.
        if (erasing.current) {
          stale.current = true;
          return true;
        }
        reads.invalidate();
        setWindow((previous) => {
          const range = refilled ?? refreshRange(previous.rows ?? [], data, around);
          return {
            ...range,
            rows: withoutRemoved(range.rows, removed),
            generation: previous.generation + 1,
          };
        });
        return removed.size === 0;
      } catch (e) {
        if (current()) {
          if (e instanceof ApiError && (e.status === 401 || e.status === 403)) fail(e);
          else if (requested && e instanceof ApiError && e.status === 404) {
            const gone = requested;
            missing?.(gone);
            if (gone !== around) {
              setWindow((previous) => ({
                ...previous,
                rows: previous.rows && withoutRemoved(previous.rows, new Set([gone])),
              }));
              setReadFailed(true);
            }
          } else setReadFailed(true);
        }
        return !current();
      }
    },
    [guildId, id, fail, reads, around, missing, reading],
  );

  useLayoutEffect(() => {
    setWindow((previous) => ({ ...previous, rows: undefined }));
    setPending(false);
    setReadFailed(false);
    if (kind !== "category") void load();
    return () => {
      selection.invalidate();
      reads.invalidate();
    };
  }, [kind, load, selection, reads]);
  // Re-read the current location without removing the conversation while the request is in flight.
  const lastVersion = useRef({ version, erased, load });
  useLayoutEffect(() => {
    const last = lastVersion.current;
    if (
      last.load === load &&
      (last.version !== version || last.erased !== erased) &&
      kind !== "category"
    )
      void load(window.rows);
    lastVersion.current = { version, erased, load };
  }, [version, erased, kind, load, window.rows]);
  const holdReads = useCallback((active: boolean) => {
    erasing.current = active;
    if (active || !stale.current) return;
    stale.current = false;
    setErased((count) => count + 1);
  }, []);
  async function extend(side: "before" | "after", anchor: string) {
    const current = reads.track();
    const removed = omissions.current;
    try {
      const page = await api.messages(guildId, id, anchor);
      // A read superseded by a reload is not a failure to show the reader.
      if (!current()) return true;
      if (removed.has(anchor)) return false;
      const older = side === "before";
      const batch = adjacent(page, anchor, older);
      setWindow((previous) => {
        const { rows } = previous;
        if (!rows || rows.at(older ? 0 : -1)?.id !== anchor) return previous;
        const extra = withoutRemoved(batch.rows, removed);
        return {
          ...previous,
          [side]: extra.length > 0 && batch.more,
          rows: older ? [...extra, ...rows] : [...rows, ...extra],
        };
      });
      return true;
    } catch (error) {
      if (!current()) return true;
      if (error instanceof ApiError) {
        if (error.status === 401 || error.status === 403) fail(error);
        if (error.status === 404) {
          missing?.(anchor);
          remove(anchor, null);
        }
      }
      return false;
    }
  }
  async function simulate() {
    const active = selection.track();
    setPending(true);
    try {
      const { saved } = await api.simulate(guildId, id);
      if (active() && (await load(readFailed ? window.rows : undefined)) && active())
        notify(saved ? "新着を1件保存しました" : "保存対象外のため記録しませんでした");
    } catch (e) {
      if (active()) fail(e);
    } finally {
      if (active()) setPending(false);
    }
  }
  function remove(message: string, result: Erasure | null) {
    // Discard only obsolete entries of a refresh already in flight. Keep its new posts.
    omissions.current.add(message);
    setWindow((previous) => ({
      ...previous,
      rows: previous.rows && withoutRemoved(previous.rows, new Set([message])),
    }));
    notify(removalNotice(result));
  }
  return {
    rows: window.rows,
    edges: window,
    extend,
    pending,
    simulate,
    remove,
    holdReads,
    retry: readFailed ? () => void load(window.rows) : undefined,
  };
}
