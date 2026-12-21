import type { Channel, Message } from "@casru/api-client";
import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../client";

export function useConversation(guildId: string, node: Channel, fail: (error: unknown) => void) {
  const [rows, setRows] = useState<Message[]>();
  const [pending, setPending] = useState(false);
  const [receipt, setReceipt] = useState<{ decision: Channel["decision"]; saved: boolean }>();
  const generation = useRef(0);
  const { id, kind, decision } = node;

  useLayoutEffect(() => {
    const active = ++generation.current;
    setReceipt(undefined);
    setRows(undefined);
    setPending(false);
    if (kind !== "category") {
      void api.messages(guildId, id).then(
        (messages) => {
          if (generation.current === active) setRows(messages);
        },
        (error) => {
          if (generation.current === active) fail(error);
        },
      );
    }
    return () => {
      generation.current++;
    };
  }, [guildId, id, kind, fail]);

  if (receipt && receipt.decision !== decision) setReceipt(undefined);

  async function simulate() {
    const active = generation.current;
    setPending(true);
    try {
      const { saved } = await api.simulate(guildId, id);
      if (generation.current !== active) return;
      const messages = await api.messages(guildId, id);
      if (generation.current !== active) return;
      setRows(messages);
      setReceipt({ decision, saved });
    } catch (error) {
      if (generation.current === active) {
        setReceipt(undefined);
        fail(error);
      }
    } finally {
      if (generation.current === active) setPending(false);
    }
  }
  const note = receipt
    ? receipt.saved
      ? "新着を1件保存しました"
      : "保存対象外のため記録しませんでした"
    : "";
  return { rows, pending, note, simulate };
}
