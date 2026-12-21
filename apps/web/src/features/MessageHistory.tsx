import type { Revision } from "@casru/api-client";
import { ArrowDownToLine, Paperclip } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { api } from "../client";
import { Dialog } from "../components/Dialog";
import { LoadStatus } from "../components/LoadStatus";
import { type Fail, useDialogTask } from "./useDialogTask";

const fileStates = {
  saved: "保存済み",
  pending: "転送中",
  oversize: "サイズ超過",
  excluded: "拡張子で除外",
  failed: "取得失敗",
  interrupted: "転送中断",
  full: "空き容量不足",
};
const timestamp = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "medium" });
type Props = {
  missing: () => void;
  guild: string;
  channel: string;
  id: string;
  fail: Fail;
  dismiss: () => void;
};
export function MessageHistory({ guild, channel, id, fail, dismiss, missing }: Props) {
  const { run, error } = useDialogTask(fail);
  const [versions, setVersions] = useState<Revision[]>();
  const onMissing = useEffectEvent(missing);
  useEffect(() => {
    void run(
      () => api.history(guild, channel, id),
      (result) => {
        if (result === null) onMissing();
        else setVersions(result);
      },
    );
  }, [guild, channel, id, run]);
  return (
    <Dialog title="履歴と添付" dismiss={dismiss}>
      <div className="history-body" aria-busy={!versions && !error}>
        <p role={error ? "alert" : undefined}>
          <LoadStatus
            loading="履歴を読み込んでいます…"
            result={error || (versions ? "" : undefined)}
          />
        </p>
        {versions && (
          <ol className="version-list enter">
            {versions.map((version) => (
              <li key={version.revision}>
                <div className="version-title">
                  <strong>{version.current ? "現在の版" : "以前の版"}</strong>
                  <time dateTime={version.at}>{timestamp.format(new Date(version.at))}</time>
                </div>
                <p>{version.content || "（本文なし）"}</p>
                {version.attachments.map((file) => {
                  const saved = file.status === "saved";
                  const info = (
                    <>
                      <Paperclip size={15} />
                      <span className="truncate">{file.name}</span>
                      <small>{file.size.toLocaleString("ja-JP")} B</small>
                      {saved ? (
                        <ArrowDownToLine size={15} />
                      ) : (
                        <small>{fileStates[file.status]}</small>
                      )}
                    </>
                  );
                  return saved ? (
                    <a
                      download={file.name}
                      className="file-line"
                      title={file.name}
                      key={file.id}
                      href={api.attachment(guild, channel, id, file.id)}
                    >
                      {info}
                    </a>
                  ) : (
                    <div className="file-line" key={file.id} title={file.name}>
                      {info}
                    </div>
                  );
                })}
              </li>
            ))}
          </ol>
        )}
      </div>
    </Dialog>
  );
}
