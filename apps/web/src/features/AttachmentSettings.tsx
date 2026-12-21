import { ChevronRight, Paperclip } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api, byteLimitError } from "../client";
import { Dialog, useDialog } from "../components/Dialog";
import { TextField } from "../components/TextField";
import { useToast } from "../components/Toast";
import { type Fail, useDialogTask } from "./useDialogTask";

export function AttachmentSettings({ fail }: { fail: Fail }) {
  const { open, key, action, dismiss } = useDialog<"policy">();
  return (
    <section>
      <h3>全サーバー共通</h3>
      <button type="button" className="attachment-trigger" onClick={() => open("policy")}>
        <Paperclip size={15} />
        添付の保存設定
        <ChevronRight size={15} />
      </button>
      {action && <PolicyDialog key={key} dismiss={dismiss} fail={fail} />}
    </section>
  );
}

function normalizeDigits(raw: string) {
  return raw
    .trim()
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
}

function PolicyDialog({ dismiss, fail }: { dismiss: () => void; fail: Fail }) {
  const { run, busy, error } = useDialogTask(fail);
  const [size, setSize] = useState("");
  const [extensions, setExtensions] = useState("");
  const [pending, setPending] = useState<number>();
  const [composing, setComposing] = useState(false);
  const [done, setDone] = useState(false);
  const notify = useToast();
  const form = useId();
  useEffect(() => {
    void run(
      () => Promise.all([api.getPolicy(), api.cleanup()]),
      ([policy, cleanup]) => {
        setSize(policy.maxBytes?.toString() ?? "");
        setExtensions(policy.excludedExtensions.join(", "));
        setPending(cleanup.pending);
      },
    );
  }, [run]);
  const raw = normalizeDigits(size);
  const maxBytes = !raw ? null : /^\d+$/.test(raw) ? Number(raw) : NaN;
  const invalid = composing ? "" : byteLimitError(maxBytes);
  const ready = pending !== undefined;
  const disabled = !ready || busy || done;
  const canSubmit = !disabled && !composing && !invalid;
  function submit() {
    if (!canSubmit) return;
    const excludedExtensions = extensions
      .split(/[,、\s]+/)
      .filter(Boolean)
      .map((item) => item.replace(/^\./, ""));
    void run(
      () => api.setPolicy({ maxBytes, excludedExtensions }),
      () => {
        setDone(true);
        notify("添付の保存設定を更新しました");
      },
    );
  }
  return (
    <Dialog
      title="添付の保存設定"
      dismiss={dismiss}
      cancel="キャンセル"
      busy={ready && busy}
      done={done}
      action={
        <button
          type="submit"
          form={form}
          disabled={!canSubmit}
          aria-busy={ready && busy}
          className="primary"
        >
          設定を保存
        </button>
      }
    >
      <p>
        全サーバーの新着と手動取得に適用します。
        <br />
        保存済みのファイルはそのまま残ります。
      </p>
      <form
        className="policy-form"
        id={form}
        aria-busy={!ready && !error}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <TextField
          label="サイズ上限（バイト）"
          unit="B"
          name="maxBytes"
          inputMode="numeric"
          autoComplete="off"
          value={size}
          disabled={disabled}
          placeholder={ready ? "上限なし" : ""}
          hint="空欄で上限なし。0 以上の整数を入力してください。"
          error={invalid}
          onChange={(event) => setSize(event.currentTarget.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setSize(event.currentTarget.value);
            setComposing(false);
          }}
        />
        <TextField
          label="除外する拡張子"
          name="excludedExtensions"
          autoComplete="off"
          spellCheck={false}
          value={extensions}
          disabled={disabled}
          placeholder={ready ? "zip, mp4" : ""}
          hint="カンマで区切って指定します。空欄では除外しません。"
          onChange={(event) => setExtensions(event.currentTarget.value)}
        />
        <div className="policy-status" role={error ? "alert" : undefined}>
          {error ? (
            <span className="error">{error}</span>
          ) : ready ? (
            <span className="enter">ファイルの消去待ち　{pending} 件</span>
          ) : (
            <span className="delayed">設定を読み込んでいます…</span>
          )}
        </div>
      </form>
    </Dialog>
  );
}
