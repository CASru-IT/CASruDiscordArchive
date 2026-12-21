import type { Channel, Erasure, Message } from "@casru/api-client";
import { useLayoutEffect, useRef, useState } from "react";
import { api, missingRecord } from "../client";
import { useToast } from "../components/Toast";
import { createRequestScope } from "../requestScope";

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

export function useConversation(guildId: string, node: Channel, fail: (error: unknown) => void) {
  const [rows, setRows] = useState<Message[]>();
  const [pending, setPending] = useState(false);
  const [selection] = useState(createRequestScope);
  const omissions = useRef<Set<string> | null>(null);
  const notify = useToast();
  const { id, kind } = node;
  useLayoutEffect(() => {
    const active = selection.track();
    omissions.current = null;
    setRows(undefined);
    setPending(false);
    if (kind !== "category") {
      void api.messages(guildId, id).then(
        (messages) => {
          if (active()) setRows(messages);
        },
        (error) => {
          if (active()) fail(error);
        },
      );
    }
    return selection.invalidate;
  }, [guildId, id, kind, fail, selection]);

  async function simulate() {
    const active = selection.track();
    const removed = new Set<string>();
    omissions.current = removed;
    setPending(true);
    try {
      const { saved } = await api.simulate(guildId, id);
      if (!active()) return;
      const messages = await api.messages(guildId, id);
      if (!active()) return;
      setRows(withoutRemoved(messages, removed));
      if (!removed.size)
        notify(saved ? "新着を1件保存しました" : "保存対象外のため記録しませんでした");
    } catch (error) {
      if (active()) fail(error);
    } finally {
      if (active()) {
        omissions.current = null;
        setPending(false);
      }
    }
  }
  function remove(message: string, result: Erasure | null) {
    // Discard only obsolete entries of a refresh already in flight. Keep its new posts.
    omissions.current?.add(message);
    setRows((previous) => previous && withoutRemoved(previous, new Set([message])));
    notify(removalNotice(result));
  }
  return { rows, pending, simulate, remove };
}
