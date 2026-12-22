import type { Channel, Erasure, Message } from "@casru/api-client";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api, missingRecord } from "../client";
import { useToast } from "../components/Toast";
import { createRequestScope } from "../requestScope";
import { useBackfill } from "./backfill/Backfill";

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
) {
  const [rows, setRows] = useState<Message[]>();
  const [edges, setEdges] = useState({ before: false, after: false, generation: 0 });
  const [pending, setPending] = useState(false);
  const [selection] = useState(createRequestScope);
  const {
    progress: { version },
  } = useBackfill();
  const omissions = useRef(new Set<string>());
  const notify = useToast();
  const { id, kind } = node;
  const [reads] = useState(createRequestScope);
  const load = useCallback(async () => {
    reads.invalidate();
    const current = reads.track();
    const removed = new Set<string>();
    omissions.current = removed;
    try {
      const data = await api.messages(guildId, id, around);
      if (!current()) return false;
      // The timeline returns the latest 100, or 49 before the anchor and 50 after it.
      const index = around ? data.findIndex((row) => row.id === around) : -1;
      setEdges((previous) => ({
        before: around ? index === 49 : data.length === 100,
        after: !!around && data.length - index - 1 === 50,
        generation: previous.generation + 1,
      }));
      setRows(withoutRemoved(data, removed));
      return removed.size === 0;
    } catch (e) {
      if (current()) {
        if (around && e instanceof ApiError && e.status === 404) missing?.(around);
        else fail(e);
      }
      return false;
    }
  }, [guildId, id, fail, reads, around, missing]);

  useLayoutEffect(() => {
    setRows(undefined);
    setPending(false);
    if (kind !== "category") void load();
    return () => {
      selection.invalidate();
      reads.invalidate();
    };
  }, [kind, load, selection, reads]);
  // Re-read the current location without removing the conversation while the request is in flight.
  const lastVersion = useRef(version);
  useLayoutEffect(() => {
    if (lastVersion.current !== version && kind !== "category") void load();
    lastVersion.current = version;
  }, [version, kind, load]);
  async function extend(side: "before" | "after", anchor: string) {
    const current = reads.track();
    const removed = omissions.current;
    try {
      const page = await api.messages(guildId, id, anchor);
      if (!current() || removed.has(anchor)) return false;
      const pivot = page.findIndex((row) => row.id === anchor);
      if (pivot < 0) return false;
      const older = side === "before";
      const batch = older ? page.slice(0, pivot) : page.slice(pivot + 1);
      setEdges((previous) => ({ ...previous, [side]: batch.length === (older ? 49 : 50) }));
      setRows((previous) => {
        if (!previous || previous.at(older ? 0 : -1)?.id !== anchor) return previous;
        const extra = withoutRemoved(batch, removed);
        return older ? [...extra, ...previous] : [...previous, ...extra];
      });
      return true;
    } catch (error) {
      if (current() && error instanceof ApiError) {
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
      if (active() && (await load()) && active())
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
    setRows((previous) => previous && withoutRemoved(previous, new Set([message])));
    notify(removalNotice(result));
  }
  return { rows, edges, extend, pending, simulate, remove };
}
