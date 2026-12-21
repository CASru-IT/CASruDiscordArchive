import type { Channel, Erasure, Message } from "@casru/api-client";
import { useLayoutEffect, useState } from "react";
import { api, missingRecord } from "../client";
import { createRequestScope } from "../requestScope";

type Receipt =
  | { kind: "capture"; decision: Channel["decision"]; saved: boolean }
  | { kind: "removal"; result: Erasure | null };

function describe(receipt: Receipt | undefined) {
  if (!receipt) return "";
  if (receipt.kind === "capture")
    return receipt.saved ? "新着を1件保存しました" : "保存対象外のため記録しませんでした";
  const { result } = receipt;
  if (!result) return missingRecord;
  const label = result.blocked ? "削除し、再取得を禁止しました" : "保存した投稿を削除しました";
  return result.pending ? `${label}（添付の消去待ち ${result.pending} 件）` : label;
}

export function useConversation(guildId: string, node: Channel, fail: (error: unknown) => void) {
  const [rows, setRows] = useState<Message[]>();
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [selection] = useState(createRequestScope);
  const { id, kind, decision } = node;

  useLayoutEffect(() => {
    const active = selection.track();
    setReceipt(undefined);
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

  if (receipt?.kind === "capture" && receipt.decision !== decision) setReceipt(undefined);

  async function simulate() {
    const active = selection.track();
    if (receipt?.kind === "removal") setReceipt(undefined);
    setPending(true);
    try {
      const { saved } = await api.simulate(guildId, id);
      if (!active()) return;
      const messages = await api.messages(guildId, id);
      if (!active()) return;
      setRows(messages);
      setReceipt({ kind: "capture", decision, saved });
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
    setReceipt({ kind: "removal", result });
  }
  return { rows, pending, note: describe(receipt), simulate, remove };
}
