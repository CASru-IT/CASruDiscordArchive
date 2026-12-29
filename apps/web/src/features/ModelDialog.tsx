import { ArrowLeft, Cpu, FileText, History as HistoryIcon, Paperclip } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { Dialog } from "../components/Dialog";
import { useToast } from "../components/Toast";
import { NoticeTemplates } from "./NoticeTemplates";
import { type Fail, useDialogTask } from "./useDialogTask";

type View = Awaited<ReturnType<typeof api.models>>;
type Target = View["targets"][number];
type Draft = Target & { enabled: boolean; secret: string; remove: boolean };
type Review = Awaited<ReturnType<typeof api.testModels>>;
const labels = { conversation: "会話の埋め込み", image: "画像の埋め込み", caption: "画像説明" };
const kinds = ["conversation", "image", "caption"] as const;
function drafts(view: View): Draft[] {
  return kinds.map((purpose) => {
    const saved = view.targets.find((t) => t.purpose === purpose);
    return {
      purpose,
      url: view.local[0] ?? "",
      model: "",

      dimensions: 0,
      hasKey: false,
      ...saved,
      enabled: !!saved || (!view.targets.length && purpose === "conversation"),
      secret: "",
      remove: false,
    };
  });
}
const actions: Record<string, string> = {
  use: "API利用",
  test: "接続テスト",
  apply: "設定の適用",
  check: "入力・接続確認",
  reauth: "再認証",
};
function History({ fail, active }: { fail: Fail; active: boolean }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.modelHistory>>>([]);
  const [more, setMore] = useState(true);
  const end = useRef<HTMLDivElement>(null);
  const { run, busy, error } = useDialogTask(fail);
  const cursor = rows.at(-1)?.id;
  useEffect(() => {
    const element = end.current;
    if (!active || !element || !more || busy || error) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) {
        observer.disconnect();
        void run(
          () => api.modelHistory(cursor ? String(cursor) : undefined),
          (page) => {
            setRows((old) => [...old, ...page]);
            setMore(page.length === 50);
          },
        );
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [more, busy, error, cursor, run, active]);
  return (
    <section className="model-history">
      <p>新しい順に表示します。操作元は共有ログインのセッションごとに区別されます。</p>
      {rows.map((r) => (
        <article key={r.id}>
          <div>
            <b>{actions[String(r.action)] ?? r.action}</b>
            <span data-error={r.result !== "ok"}>{r.result === "ok" ? "成功" : r.result}</span>
          </div>
          <small>
            {new Date(String(r.at)).toLocaleString("ja-JP")} ·{" "}
            {r.actor === "bot" ? "Bot" : "操作元 " + String(r.actor).slice(0, 10)}
          </small>
          {r.purpose && (
            <p>
              {labels[r.purpose as Target["purpose"]]} ·{" "}
              {r.operation === "query" ? "検索" : r.action === "test" ? "テスト" : "構築"} ·{" "}
              {r.count}件 · {r.ms} ms
              <br />
              {r.model}　{r.url}
            </p>
          )}
          {r.changes && <pre>{r.changes}</pre>}
        </article>
      ))}
      <div ref={end} role="status">
        {error ||
          (busy || more
            ? "履歴を読み込んでいます…"
            : rows.length
              ? "履歴は以上です"
              : "操作履歴はありません")}
      </div>
    </section>
  );
}
function failure(code: string) {
  if (code === "conflict") return "他の操作で設定が変わりました。開き直して確認してください。";
  if (code === "invalid")
    return "URLとモデル名を確認してください。外部はHTTPS、内部は許可済みURLのみ利用できます。";
  const [purpose, reason] = code.split(".");
  return (
    (labels[purpose as Target["purpose"]] ?? "接続") +
    "のテストに失敗しました。" +
    (reason === "invalid"
      ? "応答形式が不正か、構築用と検索用の次元が一致しません。"
      : "接続先、認証、モデル名を確認してください。")
  );
}
export function ModelDialog({
  busy: saving,
  done: saved,
  children,
  action,
  dismiss,
  fail,
}: {
  busy: boolean;
  done: boolean;
  children: ReactNode;
  action: ReactNode;
  dismiss: () => void;
  fail: Fail;
}) {
  const { run, busy, error } = useDialogTask(fail);
  const [view, setView] = useState<View>();
  const [rows, setRows] = useState<Draft[]>([]);
  const [review, setReview] = useState<Review>();
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [page, setPage] = useState("policy");
  const history = page === "history";
  const policy = page === "policy";
  const notices = page === "notices";

  const [historyVersion, setHistoryVersion] = useState(0);
  const [previous, setPrevious] = useState("");
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  const notify = useToast();
  useEffect(() => {
    if (page !== "models" || view) return;
    void run(api.models, (value) => {
      setView(value);
      setRows(drafts(value));
    });
  }, [run, page, view]);
  const [renew, setRenew] = useState(false);
  const selected = rows.filter((r) => r.enabled);
  const ready = selected.length > 0 && selected.every((r) => r.url.trim() && r.model.trim());
  function change(row: Draft, patch: Partial<Draft>) {
    setMessage("");
    setRows((old) => old.map((r) => (r === row ? { ...r, ...patch } : r)));
  }
  function reset() {
    setPrevious(review?.changes ?? "");
    setReview(undefined);
    setConfirmed(false);
    setPassword("");
    setMessage("");
  }
  function test() {
    if (!view || !ready || busy) return;
    setMessage("");
    const targets = selected.map(({ purpose, url, model, remove, secret }) => ({
      purpose,
      url,
      model,

      ...(remove ? { key: "" } : secret ? { key: secret } : {}),
    }));
    void run(
      () => api.testModels({ revision: view.revision, targets, reset: renew }),
      (value) => {
        setHistoryVersion((n) => n + 1);
        if (value.token) setReview(value);
        else setMessage(failure(value.error));
      },
    );
  }
  function apply() {
    if (!review || !confirmed || !password || busy) return;
    setMessage("");
    const pending = api.applyModels(review.token, password);
    setPassword("");
    void run(
      async () => {
        try {
          await pending;
          return "";
        } catch (e) {
          if (e instanceof ApiError && e.status === 422) return "管理パスワードが違います。";
          if (e instanceof ApiError && e.status === 409)
            return "確認の期限切れ、または設定が更新されました。開き直して再テストしてください。";
          throw e;
        }
      },
      (failure) => {
        if (failure) setMessage(failure);
        else {
          setDone(true);
          notify("モデルAPIの設定を保存しました");
        }
      },
    );
  }
  const rebuild = kinds.filter((p) => {
    const a = view?.targets.find((r) => r.purpose === p),
      b = review?.targets.find((r) => r.purpose === p);
    return a?.model !== b?.model || (renew && !!b) || a?.dimensions !== b?.dimensions;
  });
  return (
    <Dialog
      title="共通設定"
      busy={busy || saving}
      done={done || saved}
      dismiss={dismiss}
      cancel="キャンセル"
      action={
        <div className="pref-actions">
          <div inert={!policy}>{action}</div>
          <div inert={policy || notices || history}>
            <button
              type="button"
              className="primary model-submit"
              inert={history || notices}
              aria-hidden={history || notices}
              disabled={busy || !view || (review ? !confirmed || !password : !ready)}
              onClick={review ? apply : test}
            >
              <CrossfadeText>
                {review
                  ? busy
                    ? "適用中…"
                    : "変更を適用"
                  : busy && view
                    ? "テスト中…"
                    : "接続テストを実行"}
              </CrossfadeText>
            </button>
          </div>
        </div>
      }
    >
      <div className="preferences">
        <nav aria-label="設定の項目">
          <small>一般</small>
          {[
            { id: "policy", name: "添付の保存", icon: Paperclip },
            { id: "models", name: "モデルAPI", icon: Cpu },
            { id: "history", name: "操作履歴", icon: HistoryIcon },
            { id: "notices", name: "周知のひな形", icon: FileText },
          ].map(({ id, name, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={id === "models" ? "model-link" : undefined}
              aria-current={page === id ? "page" : undefined}
              disabled={busy || saving}
              onClick={() => {
                if (id === page) return;
                if (review) reset();

                if (id === "history") setHistoryVersion((n) => n + 1);
                setPage(id);
                setMessage("");
              }}
            >
              <Icon size={17} />
              {name}
            </button>
          ))}
        </nav>
        <div className="model-panel">
          <div className="pref-heading">
            <h3>
              <CrossfadeText>
                {policy
                  ? "添付の保存設定"
                  : notices
                    ? "周知のひな形"
                    : history
                      ? "モデルAPI の操作履歴"
                      : review
                        ? "変更内容の確認"
                        : "モデルAPI"}
              </CrossfadeText>
            </h3>
            <button type="button" inert={!review} disabled={busy} className="quiet" onClick={reset}>
              <ArrowLeft size={15} />
              編集に戻る
            </button>
          </div>
          <div className="model-stack">
            <div className="model-page scroll pref-policy" inert={!policy}>
              {children}
            </div>
            <div className="model-page scroll" inert={!notices}>
              <NoticeTemplates />
            </div>
            <div className="model-page scroll" inert={!history}>
              <History key={historyVersion} active={history} fail={fail} />
            </div>
            <div className="model-page scroll" inert={!review}>
              <section className="model-review">
                <h3>接続テストに成功しました</h3>
                <pre>{review?.changes ?? previous}</pre>
                {rebuild.length > 0 && (
                  <p>
                    再構築の対象　
                    {rebuild
                      .map((p) => (p === "caption" ? "画像説明を含む会話" : labels[p]))
                      .join("、")}
                    。必要な範囲をベクトル化の手動構築から更新してください。
                  </p>
                )}
                <p>
                  次回の検索・構築から全サーバーに適用します。実行中の構築は変更前の設定を使います。
                </p>
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{" "}
                  自動更新を含む会話・画像・検索語の送信先、目的、費用を確認しました。外部送信時は事業者の保存・学習利用の条件を確認し、許可された情報だけを送ります。
                </label>
                <label>
                  管理パスワードを再入力
                  <input
                    type="password"
                    autoComplete="current-password"
                    maxLength={256}
                    value={password}
                    disabled={busy}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              </section>
            </div>
            <div className="model-page scroll" inert={policy || notices || history || !!review}>
              {view ? (
                <section>
                  <p>
                    全サーバー共通です。テストでは有効な用途の接続先に合成データを送信します。利用料が発生する場合があります。
                  </p>
                  <datalist id="model-local">
                    {view.local.map((url) => (
                      <option key={url} value={url} />
                    ))}
                  </datalist>
                  {rows.map((row) => {
                    const { purpose, url, model, enabled, secret, remove } = row;
                    const old = view.targets.find((t) => t.purpose === purpose);
                    const same = old?.url === url;
                    return (
                      <fieldset key={purpose} disabled={busy}>
                        <label>
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={(e) => change(row, { enabled: e.target.checked })}
                          />
                          {labels[purpose]}
                        </label>
                        <div className="model-fold" inert={!enabled}>
                          <div>
                            <div className="model-fields">
                              <label>
                                接続先URL
                                <input
                                  type="url"
                                  list="model-local"
                                  value={url}
                                  maxLength={512}
                                  autoComplete="off"
                                  placeholder="https://example.com/v1"
                                  onChange={(e) =>
                                    change(row, { url: e.target.value, secret: "", remove: false })
                                  }
                                />
                              </label>
                              <label>
                                モデル名
                                <input
                                  value={model}
                                  maxLength={160}
                                  autoComplete="off"
                                  onChange={(e) => change(row, { model: e.target.value })}
                                />
                              </label>

                              <label>
                                APIキー（任意）
                                <input
                                  type="password"
                                  autoComplete="new-password"
                                  disabled={remove}
                                  value={secret}
                                  maxLength={2048}
                                  placeholder={
                                    old?.hasKey && same
                                      ? "登録済み・空欄で維持"
                                      : "認証が必要な場合に入力"
                                  }
                                  onChange={(e) => change(row, { secret: e.target.value })}
                                />
                              </label>
                              {old?.hasKey &&
                                (same ? (
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={remove}
                                      onChange={(e) =>
                                        change(row, { remove: e.target.checked, secret: "" })
                                      }
                                    />
                                    登録済みのキーを削除
                                  </label>
                                ) : (
                                  <p>変更前のAPIキーは引き継ぎません。</p>
                                ))}
                            </div>
                          </div>
                        </div>
                      </fieldset>
                    );
                  })}
                  {view.targets.length > 0 && (
                    <fieldset disabled={busy}>
                      <label>
                        <input
                          type="checkbox"
                          checked={renew}
                          onChange={(e) => setRenew(e.target.checked)}
                        />
                        既存のベクトルを再利用しない
                      </label>
                      <p>
                        同名のモデルを差し替えた場合に選択します。全サーバーで再構築まで旧ベクトルを検索できなくなります。適用後、手動構築で全期間を選んでください。
                      </p>
                    </fieldset>
                  )}
                </section>
              ) : (
                !error && <p>読み込み中…</p>
              )}
            </div>
          </div>
          {page === "models" && (message || error) && (
            <p role="alert" className="error">
              {message || error}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
