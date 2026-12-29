import { ArrowDownToLine, ChevronRight, RotateCw } from "lucide-react";
import { useRef, useState } from "react";
import { CrossfadeText } from "../../components/CrossfadeText";
import { useDialog } from "../../components/Dialog";
import { LoadStatus } from "../../components/LoadStatus";
import { RadioChoice } from "../../components/RadioChoice";
import { TextField } from "../../components/TextField";
import { useBackfill } from "./Backfill";
import { FailureList } from "./FailureList";
import { GapReport, JobReport, ReportDialog } from "./Reports";

export function ManualPanel() {
  const { manual, summary, draft, edit, busy, canSend, error, run, progress } = useBackfill();
  const panel = useRef<HTMLDivElement>(null);
  const { limited, count, retry } = draft;
  const { total, allowed } = summary;
  const { ready, jobs, problem, gaps } = progress;
  const dialog = useDialog<"取得履歴">();
  const gapDialog = useDialog<"取得が途切れた可能性">();
  const [selectedGap, setSelectedGap] = useState(false);
  const attention = jobs.filter(
    (job) => job.state === "interrupted" || job.state === "partial",
  ).length;
  const submitting = busy === "new";
  const label = submitting ? "送信中…" : retry ? "再送する" : "取得を開始";
  const status = problem
    ? "接続を再確認しています"
    : ready
      ? jobs.length
        ? `取得履歴 · ${jobs.length}件`
        : "取得履歴・未取得の添付"
      : undefined;
  return (
    <div
      className="scroll management-pane manual"
      ref={panel}
      inert={!manual}
      aria-hidden={!manual}
    >
      <section>
        <div className="target-summary">
          <strong>
            <CrossfadeText>{total ? `${total}か所を選択` : "取得対象を選択"}</CrossfadeText>
          </strong>
          <button
            type="button"
            className="subtle"
            onClick={() => edit({ selection: [] })}
            disabled={!total || !!busy}
          >
            選択解除
          </button>
        </div>
        <p>
          <CrossfadeText>
            {total
              ? `取得可能 ${allowed}か所 · 対象外 ${total - allowed}か所`
              : "左の一覧で場所にチェックを入れます。"}
          </CrossfadeText>
        </p>
        <fieldset disabled={!!busy}>
          <legend className="sr-only">取得する範囲</legend>
          <RadioChoice
            name="全期間"
            group="range"
            value="all"
            checked={!limited}
            change={() => edit({ limited: false })}
          >
            取得できる最も古い投稿まで
          </RadioChoice>
          <RadioChoice
            name="件数指定"
            group="range"
            value="limited"
            checked={limited}
            change={() => edit({ limited: true })}
          >
            各チャンネル・スレッドの未保存分
          </RadioChoice>
        </fieldset>
        <div className="fold" inert={!limited} aria-hidden={!limited}>
          <div>
            <TextField
              label="各対象の新規件数"
              hint="保存済みの投稿は数えません"
              unit="件"
              inputMode="numeric"
              value={count}
              disabled={!!busy}
              onChange={(e) => edit({ count: e.currentTarget.value })}
              error={error}
            />
          </div>
        </div>
        <button
          type="button"
          className="primary"
          disabled={!canSend}
          aria-label={label}
          aria-busy={submitting}
          onClick={() => void run()}
        >
          <ArrowDownToLine size={15} />
          <CrossfadeText>{label}</CrossfadeText>
        </button>
      </section>
      <section className="reports">
        <div className="report-heading">
          <button
            type="button"
            className="vector-disclosure"
            aria-label="取得履歴"
            aria-haspopup="dialog"
            onClick={() => dialog.open("取得履歴")}
          >
            <ChevronRight size={15} />
            <LoadStatus loading="進捗を確認中…" result={status} />
          </button>
          <button
            type="button"
            className="subtle"
            aria-label="進捗を更新"
            onClick={() => progress.reload()}
          >
            <RotateCw size={14} />
          </button>
        </div>
        <div className="fold" aria-hidden={!attention}>
          <div>
            <small className="vector-attention">
              <CrossfadeText>{attention ? "中断・部分完了 " + attention + "件" : ""}</CrossfadeText>
            </small>
          </div>
        </div>
        {dialog.action && (
          <ReportDialog
            key={dialog.key}
            title="取得履歴"
            dismiss={dialog.dismiss}
            count={jobs.length}
          >
            {(limit) => (
              <>
                <FailureList />
                {jobs.length ? (
                  jobs
                    .slice(0, limit)
                    .map((job, index) => <JobReport job={job} key={job.id} first={index === 0} />)
                ) : (
                  <p>
                    {ready && !problem ? "手動取得の履歴はありません" : (status ?? "進捗を確認中…")}
                  </p>
                )}
              </>
            )}
          </ReportDialog>
        )}
      </section>
      <div className="fold" aria-hidden={!gaps.length} inert={!gaps.length}>
        <div>
          <section className="reports">
            <button
              type="button"
              className="vector-disclosure"
              aria-haspopup="dialog"
              aria-label="取得が途切れた可能性"
              onClick={() => {
                setSelectedGap(false);
                gapDialog.open("取得が途切れた可能性");
              }}
            >
              <ChevronRight size={15} />
              <CrossfadeText>{`取得が途切れた可能性 · ${gaps.length}件`}</CrossfadeText>
            </button>
            {gapDialog.action && (
              <ReportDialog
                key={gapDialog.key}
                title={gapDialog.action}
                dismiss={gapDialog.dismiss}
                count={gaps.length}
                done={selectedGap || !gaps.length}
              >
                {(limit) =>
                  gaps.slice(0, limit).map((gap) => (
                    <GapReport
                      key={gap.from}
                      gap={gap}
                      select={() => {
                        edit({
                          selection: gap.places.map((p) => ({
                            guildId: p.guildId,
                            nodeId: p.channelId,
                          })),
                        });
                        setSelectedGap(true);
                        panel.current?.scrollTo({
                          top: 0,
                          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
                            ? "instant"
                            : "smooth",
                        });
                      }}
                    />
                  ))
                }
              </ReportDialog>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
