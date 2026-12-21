import { ArrowRight, KeyRound, LoaderCircle, Terminal } from "lucide-react";
import { useState } from "react";
import { ApiError, api } from "../client";

export function Login({ refresh }: { refresh: () => Promise<void> }) {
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
          setPending(true);
          setError("");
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
        <label htmlFor="password">パスワード</label>
        <input
          id="password"
          type="password"
          name="password"
          required
          maxLength={256}
          autoComplete="current-password"
        />
        <button className="primary" disabled={pending} type="submit">
          ログイン {pending ? <LoaderCircle className="animate-spin" /> : <ArrowRight />}
        </button>
        <div role="alert" className="error">
          {error}
        </div>
      </form>
      <div className="env">
        <Terminal size={15} /> ローカル開発環境
      </div>
    </main>
  );
}
