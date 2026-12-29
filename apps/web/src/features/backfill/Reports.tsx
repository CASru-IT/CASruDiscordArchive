import type { CaptureGap, Guild, Job } from "@casru/api-client";
import { ChevronDown, Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import { CrossfadeText } from "../../components/CrossfadeText";
import { Dialog } from "../../components/Dialog";
import { useBackfill } from "./Backfill";
import { Period } from "./Period";

const status = {
  queued: "待機中",
  running: "取得中",
  completed: "完了",
  skipped: "対象外",
  partial: "部分完了",
  interrupted: "中断",
};
const reasons = {
  limit: "指定件数",
  end: "終端",
  denied: "権限不足",
  unknown: "場所不明",
  excluded: "設定で除外",
  disabled: "保存停止中",
  interrupted: "中断",
};
const formatter = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
export const stamp = (value: string) => formatter.format(new Date(value));
export function location(guilds: Guild[], p: CaptureGap["places"][number]) {
  const guild = guilds.find((g) => g.id === p.guildId);
  const node = guild?.nodes.find((n) => n.id === p.channelId);
  const owner =
    node?.kind === "thread" ? guild?.nodes.find((n) => n.id === node.parentId)?.name : null;
  return [guild?.name ?? p.guildId, owner, node?.name ?? p.channelId].filter(Boolean).join(" / ");
}
export function ReportDialog({
  title,
  dismiss,
  count,
  done = false,
  children,
}: {
  title: string;
  dismiss: () => void;
  count: number;
  done?: boolean;
  children: (limit: number) => ReactNode;
}) {
  const [limit, setLimit] = useState(20);
  return (
    <Dialog title={title} dismiss={dismiss} done={done}>
      <div
        className="vectors vector-list"
        onScroll={(e) => {
          const box = e.currentTarget;
          if (limit < count && box.scrollHeight - box.scrollTop - box.clientHeight < 100)
            setLimit(limit + 20);
        }}
      >
        {children(limit)}
      </div>
    </Dialog>
  );
}
export function Report({
  open,
  setOpen,
  heading,
  children,
}: {
  open: boolean;
  setOpen: (b: boolean) => void;
  heading: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="report enter">
      <button className="summary" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{heading}</span>
        <ChevronDown size={15} />
      </button>
      <div className="fold" aria-hidden={!open} inert={!open}>
        <div>{children}</div>
      </div>
    </div>
  );
}
export function JobReport({ job, first }: { job: Job; first: boolean }) {
  const { guilds, busy, run } = useBackfill();
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? (first || job.state === "interrupted");
  const added = job.targets.reduce((sum, t) => sum + t.added, 0);
  const pending = busy === job.id;
  const label = pending ? "再開中…" : "再開する";
  const range = job.limit === null ? "全期間" : `各${job.limit}件`;
  return (
    <Report
      open={open}
      setOpen={setChoice}
      heading={
        <>
          <time dateTime={job.requestedAt}>{stamp(job.requestedAt)}</time>
          <span className="job-line">
            <strong data-state={job.state}>
              <CrossfadeText>{status[job.state]}</CrossfadeText>
            </strong>
            <CrossfadeText>{`${range} · ${added}件追加`}</CrossfadeText>
          </span>
        </>
      }
    >
      <div
        className="fold"
        aria-hidden={job.state !== "interrupted"}
        inert={job.state !== "interrupted"}
      >
        <div>
          <button
            type="button"
            className="action"
            disabled={!!busy}
            aria-label={label}
            onClick={() => void run(job.id)}
          >
            <Play size={13} />
            <CrossfadeText>{label}</CrossfadeText>
          </button>
        </div>
      </div>
      <section className="target-progress" aria-label="対象別の進捗">
        {job.targets.map((t) => (
          <div className="place-line enter" key={`${t.guildId}/${t.channelId}`}>
            <span className="period-line">
              <CrossfadeText>{location(guilds, t)}</CrossfadeText>
              <Period target={t} />
            </span>
            <small>
              <CrossfadeText>{`${t.scanned}件走査 · ${t.added}件追加 · ${t.reactions ? `${t.state === "running" || t.state === "queued" ? "リアクションの人を取得中" : "リアクションの人が未取得"}（残り${t.reactions}件） · ` : ""}${t.reason ? reasons[t.reason] : status[t.state]}`}</CrossfadeText>
            </small>
          </div>
        ))}
        <small>
          ％は依頼時点から作成日まで遡った期間の割合です。追加数は消去後も変わりません。
        </small>
      </section>
    </Report>
  );
}
export function GapReport({ gap, select }: { gap: CaptureGap; select: () => void }) {
  const { guilds, busy } = useBackfill();
  const [open, setOpen] = useState(false);
  return (
    <Report
      open={open}
      setOpen={setOpen}
      heading={
        <>
          <time dateTime={gap.from}>{stamp(gap.from)} 〜</time>
          <time dateTime={gap.to}>{stamp(gap.to)}</time>
          <span className="job-line">{gap.places.length}か所</span>
        </>
      }
    >
      <button type="button" className="action" disabled={!!busy} onClick={select}>
        この範囲を選択
      </button>
      {gap.places.map((p) => (
        <div className="place-line" key={`${p.guildId}/${p.channelId}`}>
          <CrossfadeText>{location(guilds, p)}</CrossfadeText>
        </div>
      ))}
    </Report>
  );
}
