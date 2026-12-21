import type { AttachmentPolicy } from "@casru/api-client";
import { ChevronRight, Paperclip } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { Dialog } from "../components/Dialog";
import { type Fail, useDialogTask } from "./useDialogTask";

export function AttachmentSettings({ fail }: { fail: Fail }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <h3>全サーバー共通</h3>
      <button type="button" className="attachment-trigger" onClick={() => setOpen(true)}>
        <Paperclip size={15} />
        添付の保存設定
        <ChevronRight size={15} />
      </button>
      {open && <PolicyDialog dismiss={() => setOpen(false)} fail={fail} />}
    </section>
  );
}

function PolicyDialog({ dismiss, fail }: { dismiss: () => void; fail: Fail }) {
  const { run, busy, error } = useDialogTask(fail);
  const [value, setValue] = useState<{ policy: AttachmentPolicy; pending: number }>();
  const [invalid, setInvalid] = useState("");
  const [done, setDone] = useState(false);
  const form = useId();
  useEffect(() => {
    void run(async () => {
      const [policy, { pending }] = await Promise.all([api.getPolicy(), api.cleanup()]);
      return { policy, pending };
    }, setValue);
  }, [run]);
  function submit(data: FormData) {
    const raw = String(data.get("maxBytes") ?? "").trim();
    const maxBytes = raw === "" ? null : Number(raw);
    if (maxBytes !== null && (!/^\d+$/.test(raw) || !Number.isSafeInteger(maxBytes))) {
      setInvalid("上限には0以上の整数を入力してください。");
      return;
    }
    const excludedExtensions = String(data.get("excludedExtensions") ?? "")
      .split(/[,、\s]+/)
      .filter(Boolean)
      .map((item) => item.replace(/^\./, ""));
    setInvalid("");
    void run(
      () => api.setPolicy({ maxBytes, excludedExtensions }),
      () => setDone(true),
    );
  }
  return (
    <Dialog
      title="添付の保存設定"
      dismiss={dismiss}
      cancel="キャンセル"
      busy={!!value && busy}
      done={done}
      action={
        <button
          type="submit"
          form={form}
          disabled={!value || busy || done}
          aria-busy={busy}
          className="primary"
        >
          設定を保存
        </button>
      }
    >
      <p>全サーバーの新着と手動取得に適用します。保存済みのファイルはそのまま残ります。</p>
      {value ? (
        <form
          className="policy-form enter"
          id={form}
          onSubmit={(e) => {
            e.preventDefault();
            submit(new FormData(e.currentTarget));
          }}
        >
          <label>
            サイズ上限（バイト）
            <input
              name="maxBytes"
              disabled={busy || done}
              inputMode="numeric"
              autoComplete="off"
              placeholder="空欄で上限なし"
              defaultValue={value.policy.maxBytes ?? ""}
            />
          </label>
          <label>
            除外する拡張子
            <input
              name="excludedExtensions"
              disabled={busy || done}
              autoComplete="off"
              spellCheck={false}
              placeholder="例　zip, mp4"
              defaultValue={value.policy.excludedExtensions.join(", ")}
            />
          </label>
          <p>拡張子はカンマで区切ります。どちらも空欄にするとすべての添付を保存します。</p>
          <p>ファイルの消去待ち　{value.pending} 件</p>
        </form>
      ) : (
        busy && <p>読み込み中…</p>
      )}
      {(invalid || error) && (
        <p role="alert" className="error">
          <CrossfadeText>{invalid || error}</CrossfadeText>
        </p>
      )}
    </Dialog>
  );
}
