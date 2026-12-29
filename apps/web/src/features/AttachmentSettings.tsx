import { Settings } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api, byteLimitError } from "../client";
import { Dialog, useDialog } from "../components/Dialog";
import { LoadStatus } from "../components/LoadStatus";
import { decimalInteger } from "../components/numericInput";
import { TextField } from "../components/TextField";
import { useToast } from "../components/Toast";
import { ModelDialog } from "./ModelDialog";
import { type Fail, useDialogTask } from "./useDialogTask";

export function AttachmentSettings({ fail }: { fail: Fail }) {
  const { open, key, action, dismiss } = useDialog<"policy" | "models">();
  return (
    <>
      <button
        type="button"
        className="common-settings"
        aria-label="共通設定"
        aria-haspopup="dialog"
        onClick={() => open("policy")}
      >
        <Settings size={20} />
        <span>共通設定</span>
      </button>
      {action === "policy" && (
        <PolicyDialog key={key} dismiss={dismiss} fail={fail} models={() => open("models")} />
      )}
      {action === "models" && (
        <ModelDialog key={key} dismiss={dismiss} fail={fail} back={() => open("policy")} />
      )}
    </>
  );
}

function PolicyDialog({
  dismiss,
  fail,
  models,
}: {
  dismiss: () => void;
  fail: Fail;
  models: () => void;
}) {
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
  const maxBytes = decimalInteger(size);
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
      title="共通設定"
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
      <button type="button" className="model-link" disabled={busy} onClick={models}>
        モデルAPI<span>接続設定・操作履歴　›</span>
      </button>
      <h3>添付の保存設定</h3>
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
          <LoadStatus
            loading="設定を読み込んでいます…"
            result={error || (ready ? `ファイルの消去待ち　${pending} 件` : undefined)}
          />
        </div>
      </form>
    </Dialog>
  );
}
