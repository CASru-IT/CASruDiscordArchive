import type { Reactions, Revision } from "@casru/api-client";
import { ArrowDownToLine, Paperclip } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { api } from "../client";
import { Dialog } from "../components/Dialog";
import { LoadStatus } from "../components/LoadStatus";
import { EmojiMark } from "./EmojiMark";
import { type Fail, useDialogTask } from "./useDialogTask";

export const fileStates = {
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
  const [reactions, setReactions] = useState<Reactions>();
  const onMissing = useEffectEvent(missing);
  useEffect(() => {
    void run(
      () => Promise.all([api.history(guild, channel, id), api.reactions(guild, channel, id)]),
      ([result, reacted]) => {
        if (result === null || reacted === null) return onMissing();
        setVersions(result);
        setReactions(reacted);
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
        {/* The dialog body stacks its children, so the two lists share one. */}
        <div>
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
          {reactions && reactions.reactions.length + reactions.history.length > 0 && (
            <ReactionRecord reactions={reactions} />
          )}
        </div>
      </div>
    </Dialog>
  );
}

const personName = (user: { id: string; name: string | null } | null) =>
  user ? (user.name ?? `ID ${user.id}`) : "取得できなかった人";

function ReactionRecord({ reactions: { reactions, history } }: { reactions: Reactions }) {
  return (
    <section className="reaction-record enter" aria-label="リアクション">
      <h3>現在のリアクション</h3>
      {reactions.length ? (
        <ul>
          {reactions.map(({ emoji, count, users }) => (
            <li key={emoji.id ?? emoji.name}>
              <EmojiMark emoji={emoji} />
              <strong>{count}</strong>
              <span>{users.map(personName).join("、") || "付けた人は未取得"}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>ありません</p>
      )}
      <h3>付け外しの記録</h3>
      {!history.length && <p>ありません</p>}
      <ol>
        {history.map((change, index) => (
          // The record is append only, so positions are stable.
          // biome-ignore lint/suspicious/noArrayIndexKey: entries have no identity of their own
          <li key={index}>
            <EmojiMark emoji={change.emoji} />
            <span>
              {personName(change.user)}が{change.action === "add" ? "付けた" : "外した"}
              {change.burst && "（スーパーリアクション）"}
            </span>
            <small>
              <time dateTime={change.at}>{timestamp.format(new Date(change.at))}</time>
              {change.source === "sync" && " の手動取得で確認"}
            </small>
          </li>
        ))}
      </ol>
    </section>
  );
}
