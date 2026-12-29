import { ArrowRight, PackageCheck, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type UpdateInfo } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { Dialog, useDialog } from "../components/Dialog";

function advice(data: UpdateInfo) {
  if (data.blocked || data.busy) return data.message;
  if (!data.latest) return "公開版を確認できません。時間をおいて再読み込みしてください。";
  if (data.current === data.latest) return "最新版を使用しています。";
  if (!data.backup)
    return "更新前に運用者がバックアップの復元を確認し、サーバーで confirm-backup を実行してください。";
  return "更新は画面を閉じても続きます。接続が切れたら同じURLを再読み込みしてください。";
}
export function UpdateDialog() {
  const [info, setInfo] = useState<UpdateInfo>();
  const { key, action, open, dismiss } = useDialog<"update">();
  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function check() {
      const next = await api.updates().catch(() => undefined);
      if (stopped) return;
      if (next) setInfo(next);
      timer = window.setTimeout(check, next?.busy ? 5000 : next?.latest ? 300000 : 30000);
    }
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);
  if (!info) return null;
  const available = !!info.latest && info.latest !== info.current;
  const label = info.busy ? "更新中" : available ? "新しいバージョンがあります" : "システム更新";
  return (
    <>
      <button
        type="button"
        className="archive-update"
        data-notify={available || info.blocked}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => open("update")}
      >
        <RefreshCw size={18} />
        <span>{label}</span>
      </button>
      {action && <Confirmation key={key} dismiss={dismiss} changed={setInfo} />}
    </>
  );
}

function Confirmation({
  dismiss,
  changed,
}: {
  dismiss: () => void;
  changed: (value: UpdateInfo) => void;
}) {
  const [data, setData] = useState<UpdateInfo>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let closed = false;
    api
      .updates()
      .then((value) => {
        if (!closed) {
          setData(value);
          changed(value);
        }
      })
      .catch(() => {
        if (!closed) setNotice("確認できません。画面を再読み込みしてください。");
      });
    return () => {
      closed = true;
    };
  }, [changed]);
  const available = data && data.latest && data.latest !== data.current;
  const allowed = available && data.backup && !data.busy && !data.blocked && !notice;
  async function install() {
    if (!allowed || pending || !data) return;
    setPending(true);
    try {
      await api.installUpdate(data.latest, data.sha);
      const message =
        "更新を受け付けました。画面を閉じても続きます。再読み込みで進捗と結果を確認できます。";
      changed({ ...data, busy: true, message });
      setNotice(message);
    } catch {
      setNotice(
        "受付結果を確認できません。再実行する前に画面を再読み込みし、稼働版と進捗を確認してください。",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      title="システム更新"
      dismiss={dismiss}
      busy={pending}
      cancel={allowed ? "キャンセル" : "閉じる"}
      action={
        <button className="primary" type="button" disabled={!allowed || pending} onClick={install}>
          <CrossfadeText>{pending ? "受付中…" : "更新を実行"}</CrossfadeText>
        </button>
      }
    >
      <section className="update-summary">
        <div className="update-versions">
          <PackageCheck size={21} />
          <strong>{data?.current || "—"}</strong>
          <ArrowRight size={16} />
          <strong>{data?.latest || "—"}</strong>
        </div>
        <p role="status">
          <CrossfadeText>
            {notice || (data ? advice(data) : "稼働版を確認しています…")}
          </CrossfadeText>
        </p>
        {data?.message && !data.busy && !data.blocked && !notice && (
          <p>前回の結果　{data.message}</p>
        )}
        {data && available && (
          <div className="update-detail">
            <dl>
              <dt>再起動</dt>
              <dd>{data.changed.join("・") || "なし"}</dd>
              <dt>DB移行</dt>
              <dd>{data.migration ? "あり" : "なし"}</dd>
              <dt>バックアップ</dt>
              <dd>{data.backup ? "復元確認済み" : "要確認"}</dd>
            </dl>
            <h3>変更内容</h3>
            <p>{data.notes || "公開版の説明はありません。"}</p>
          </div>
        )}
      </section>
    </Dialog>
  );
}
