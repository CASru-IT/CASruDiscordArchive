import { ArrowDownToLine, RotateCw } from "lucide-react";
import { useRef } from "react";
import { CrossfadeText } from "../../components/CrossfadeText";
import { LoadStatus } from "../../components/LoadStatus";
import { RadioChoice } from "../../components/RadioChoice";
import { TextField } from "../../components/TextField";
import { useBackfill } from "./Backfill";
import { GapReport, JobReport } from "./Reports";

export function ManualPanel() {
  const { manual, summary, draft, edit, busy, canSend, error, run, progress } = useBackfill();
  const panel = useRef<HTMLDivElement>(null);
  const { limited, count, retry } = draft;
  const { total, allowed } = summary;
  const { ready, jobs, problem, gaps } = progress;
  const submitting = busy === "new";
  const label = submitting ? "送信中…" : retry ? "再送する" : "取得を開始";
  const status = problem
    ? "接続を再確認しています"
    : ready
      ? jobs.length
        ? `取得履歴 · ${jobs.length}件`
        : "取得履歴はありません"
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
          <h3>
            <LoadStatus loading="進捗を確認中…" result={status} />
          </h3>
          <button
            type="button"
            className="subtle"
            aria-label="進捗を更新"
            onClick={() => progress.reload()}
          >
            <RotateCw size={14} />
          </button>
        </div>
        {jobs.map((job, index) => (
          <JobReport job={job} key={job.id} first={index === 0} />
        ))}
      </section>
      <div className="fold" aria-hidden={!gaps.length} inert={!gaps.length}>
        <div>
          <section className="reports">
            <h3>取得が途切れた可能性</h3>
            {gaps.map((gap) => (
              <GapReport
                key={gap.from}
                gap={gap}
                select={() => {
                  edit({
                    selection: gap.places.map((p) => ({ guildId: p.guildId, nodeId: p.channelId })),
                  });
                  panel.current?.scrollTo({
                    top: 0,
                    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
                      ? "instant"
                      : "smooth",
                  });
                }}
              />
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
