import type { Erasure, Message } from "@casru/api-client";
import { useEffect, useState } from "react";
import { api, type EraseMode } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { Dialog } from "../components/Dialog";
import { RadioChoice } from "../components/RadioChoice";
import { type Fail, useDialogTask } from "./useDialogTask";

type Props = {
  guild: string;
  channel: string;
  row: Message;
  dismiss: () => void;
  removed: (result: Erasure | null) => void;
  fail: Fail;
  erasing: (active: boolean) => void;
};
export function EraseMessage({ guild, channel, row, removed, fail, dismiss, erasing }: Props) {
  const [mode, setMode] = useState<EraseMode>("normal");
  const { run, busy, error } = useDialogTask(fail);
  const prevent = mode === "prevent";
  useEffect(() => {
    if (!busy) return;
    erasing(true);
    return () => erasing(false);
  }, [busy, erasing]);
  return (
    <Dialog
      title="保存した投稿を削除"
      dismiss={dismiss}
      busy={busy}
      cancel="キャンセル"
      action={
        <button
          type="button"
          className="primary danger"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void run(() => api.erase(guild, channel, row.id, mode), removed)}
        >
          <CrossfadeText>{prevent ? "削除して再取得を禁止する" : "削除する"}</CrossfadeText>
        </button>
      }
    >
      <div className="erase-preview">
        <b>{row.author}</b>
        <p>{row.content || "（本文なし）"}</p>
      </div>
      <p>保存したすべての版と添付を削除します。Discordの投稿には影響しません。</p>
      <fieldset className="erase-choices" disabled={busy}>
        <legend className="sr-only">削除方法</legend>
        <RadioChoice
          group="erasure"
          value="normal"
          name="通常削除"
          checked={!prevent}
          change={() => setMode("normal")}
        >
          Discordから取得できる場合は再保存できます。
        </RadioChoice>
        <RadioChoice
          group="erasure"
          value="prevent"
          name="削除して再取得禁止"
          checked={prevent}
          change={() => setMode("prevent")}
        >
          本人からの依頼用。この投稿を今後も保存しません。
        </RadioChoice>
      </fieldset>
      <div className="fold" aria-hidden={!error}>
        <div>
          <p role={error ? "alert" : undefined} className="error">
            <CrossfadeText>{error || ""}</CrossfadeText>
          </p>
        </div>
      </div>
    </Dialog>
  );
}
