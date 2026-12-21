import type { Channel, Erasure, Message } from "@casru/api-client";
import { useLayoutEffect, useState } from "react";
import { api, missingRecord } from "../client";
import { createRequestScope } from "../requestScope";

export function useConversation(guildId: string, node: Channel, fail: (error: unknown) => void) {
  const [rows, setRows] = useState<Message[]>();
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<{ decision: Channel["decision"]; saved: boolean }>();
  const [removal, setRemoval] = useState<Erasure | null>();
  const [selection] = useState(createRequestScope);
  const { id, kind, decision } = node;

  useLayoutEffect(() => {
    const active = selection.track();
    setReceipt(undefined);
    setRemoval(undefined);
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

  if (receipt && receipt.decision !== decision) setReceipt(undefined);

  async function simulate() {
    const active = selection.track();
    setRemoval(undefined);
    setPending(true);
    try {
      const { saved } = await api.simulate(guildId, id);
      if (!active()) return;
      const messages = await api.messages(guildId, id);
      if (!active()) return;
      setRows(messages);
      setReceipt({ decision, saved });
    } catch (error) {
      if (active()) {
        setReceipt(undefined);
        fail(error);
      }
    } finally {
      if (active()) setPending(false);
    }
  }
  function remove(message: string, result: Erasure | null) {
    selection.invalidate();
    setRows((previous) =>
      previous
        ?.filter((row) => row.id !== message)
        .map((row) =>
          row.referenceTarget?.id === message ? { ...row, referenceTarget: null } : row,
        ),
    );
    setPending(false);
    setReceipt(undefined);
    setRemoval(result);
  }
  const note =
    removal === null
      ? missingRecord
      : removal
        ? (removal.blocked ? "削除し、再取得を禁止しました" : "保存した投稿を削除しました") +
          (removal.pending ? `（添付の消去待ち ${removal.pending} 件）` : "")
        : receipt
          ? receipt.saved
            ? "新着を1件保存しました"
            : "保存対象外のため記録しませんでした"
          : "";
  return { rows, pending, note, simulate, remove };
}
