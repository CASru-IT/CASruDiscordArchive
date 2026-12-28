import { ArrowRight, KeyRound, Terminal } from "lucide-react";
import { useState } from "react";
import { ApiError, api } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { TextField } from "../components/TextField";

export function Login({
  refresh,
  loggingOut,
  logoutError,
  retryLogout,
}: {
  refresh: () => Promise<void>;
  loggingOut: boolean;
  logoutError: string;
  retryLogout: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <main className="login enter">
      <div className="wordmark">
        <img src="/mark.svg" alt="" />
        CASru <span>Discord Archive</span>
      </div>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (loggingOut) return;
          setPending(true);
          try {
            await api.login(String(new FormData(event.currentTarget).get("password")));
            await refresh();
          } catch (e) {
            setError(
              e instanceof ApiError && e.status === 401
                ? "パスワードを確認してください。"
                : e instanceof Error
                  ? e.message
                  : "ログインできませんでした。",
            );
          } finally {
            setPending(false);
          }
        }}
      >
        <div className="login-symbol">
          <KeyRound size={22} />
        </div>
        <h1>管理画面にログイン</h1>
        <p>アーカイブの共通パスワードを入力してください。</p>
        <TextField
          label="パスワード"
          id="password"
          type="password"
          name="password"
          required
          maxLength={256}
          autoComplete="current-password"
        />
        <button
          className="primary"
          disabled={pending || loggingOut}
          aria-busy={pending || loggingOut}
          type="submit"
        >
          <CrossfadeText>{pending ? "ログイン中…" : "ログイン"}</CrossfadeText>
          <ArrowRight />
        </button>
        <div role="alert" className="error">
          <CrossfadeText>{logoutError}</CrossfadeText>
          <CrossfadeText>{error}</CrossfadeText>
        </div>
        <div className="logout-retry" data-visible={Boolean(logoutError)}>
          <button
            type="button"
            disabled={!logoutError || pending || loggingOut}
            tabIndex={logoutError ? undefined : -1}
            aria-hidden={!logoutError}
            onClick={() => void retryLogout()}
          >
            ログアウトを再試行
          </button>
        </div>
      </form>
      <div className="env">
        <Terminal size={15} /> ローカル開発環境
      </div>
    </main>
  );
}
