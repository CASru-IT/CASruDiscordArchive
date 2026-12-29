import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, api } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { Dialog, useDialog } from "../components/Dialog";
import { TextField } from "../components/TextField";

type Props = { end: () => void; empty?: boolean };
export function Credentials({ end, empty }: Props) {
  const dialog = useDialog<"settings">();
  return (
    <>
      <button
        type="button"
        title="認証設定"
        aria-label="認証設定"
        aria-haspopup="dialog"
        onClick={() => dialog.open("settings")}
      >
        <KeyRound size={16} />
        {empty && "認証設定"}
      </button>
      {dialog.action && (
        <Editor key={dialog.key} end={end} empty={!!empty} dismiss={dialog.dismiss} />
      )}
    </>
  );
}
const status: Record<string, string> = {
  checking: "接続を確認しています…",
  connected: "接続済み",
  offline: "切断中",
  empty: "未設定",
  failed: "接続失敗。トークンとBotの権限を確認してください。",
  cancelled: "変更が取り消されました",
};
function Editor({ end, empty, dismiss }: Props & { dismiss: () => void }) {
  const [view, setView] = useState<Awaited<ReturnType<typeof api.credentials>>>();
  const [bot, setBot] = useState(!!empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function read() {
      try {
        const result = await api.credentials();
        if (!live) return;
        setView(result);
        if (!result.discord) setBot(false);
        if (result.state === "checking") timer = window.setTimeout(read, 2000);
      } catch (e) {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) end();
        else setError("認証設定を読み込めません。開き直してください。");
      }
    }
    if (reload) timer = window.setTimeout(read, 1000);
    else void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [reload, end]);
  return (
    <Dialog title="認証設定" busy={busy} dismiss={dismiss}>
      <div className="credential-panel">
        <nav aria-label="変更する認証情報">
          {["管理パスワード", "Botトークン"].map((label, i) => (
            <button
              key={label}
              type="button"
              disabled={busy}
              aria-pressed={bot === !!i}
              onClick={() => {
                setBot(!!i);
                setError("");
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        {view && (
          <form
            key={String(bot)}
            className="enter"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const form = event.currentTarget;
              const data = new FormData(form);
              const value = String(data.get("next"));
              const current = String(data.get("password"));
              if (!bot && value !== data.get("confirm")) {
                setError("新しいパスワードが一致しません。");
                return;
              }
              if (value.trim() !== value || value === current) {
                setError("前後の空白を除き、現在のパスワードと異なる値を入力してください。");
                return;
              }
              setBusy(true);
              setError("");
              try {
                await api.changeCredential(bot ? "bot" : "password", current, value, view.revision);
                form.reset();
                if (!bot) {
                  end();
                  return;
                }
                setView({ ...view, state: "checking" });
                setReload((x) => x + 1);
              } catch (e) {
                if (e instanceof ApiError && e.status === 401) {
                  end();
                  return;
                }
                form.reset();
                setError(
                  e instanceof ApiError && e.status === 409
                    ? "設定が更新されました。開き直してください。"
                    : e instanceof ApiError && e.status === 422
                      ? "現在のパスワードと入力内容を確認してください。"
                      : e instanceof Error
                        ? e.message
                        : "変更に失敗しました。",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            {bot ? (
              <p role="status">
                <CrossfadeText>
                  {view.discord
                    ? "Discord · " + (status[view.state] ?? "確認中")
                    : "模擬環境では実際のBotトークンを登録できません。"}
                </CrossfadeText>
              </p>
            ) : (
              <p>変更すると、この端末を含むすべての端末からログアウトします。</p>
            )}
            {(!bot || view.discord) && (
              <>
                <TextField
                  type="password"
                  name="password"
                  autoComplete="current-password"
                  label="現在の管理パスワード"
                  maxLength={256}
                  required
                />
                <TextField
                  type="password"
                  name="next"
                  autoComplete={bot ? "off" : "new-password"}
                  label={bot ? "新しいBotトークン" : "新しい管理パスワード"}
                  hint={
                    bot
                      ? "接続を確認してから反映します。登録済みの値は表示しません。"
                      : "16〜256文字。前後の空白は使用できません。"
                  }
                  minLength={16}
                  maxLength={bot ? 512 : 256}
                  required
                />
                {!bot && (
                  <TextField
                    type="password"
                    name="confirm"
                    autoComplete="new-password"
                    label="新しい管理パスワード（確認）"
                    maxLength={256}
                    required
                  />
                )}
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || (bot && view.state === "checking")}
                >
                  <CrossfadeText>
                    {busy ? "送信中…" : bot ? "接続を確認して保存" : "変更してログアウト"}
                  </CrossfadeText>
                </button>
              </>
            )}
          </form>
        )}
        <div className="error" role="alert">
          <CrossfadeText>{error}</CrossfadeText>
        </div>
      </div>
    </Dialog>
  );
}
