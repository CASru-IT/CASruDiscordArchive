import { Layers, RotateCw } from "lucide-react";
import { useState } from "react";
import type { VectorJob } from "../../client";
import { CrossfadeText } from "../../components/CrossfadeText";
import { RadioChoice } from "../../components/RadioChoice";
import { TextField } from "../../components/TextField";
import { useBackfill } from "./Backfill";
import { location, Report, stamp } from "./Reports";

const state = {
  queued: "待機中",
  running: "構築中",
  completed: "完了",
  interrupted: "中断",
  partial: "一部未完了",
};
const guide: Record<string, string> = {
  capacity: "空き容量を確認してください",
  expired: "処理が途切れました",
  stopped: "Botが停止しました",
  changed: "保存内容が変わりました",
  unconfigured: "生成サービスの設定を確認してください",
  configuration: "生成設定が変わりました",
  storage: "保存先と索引を確認してください",
  index: "検索索引に接続できません",
  unavailable: "生成サービスに接続できません",
  invalid: "生成結果を確認できません",
  limit: "入力上限を超えています",
  timeout: "生成が時間切れになりました",
  missing: "検索データが不足しています",
  oversize: "添付の保存上限を確認してください",
  excluded: "添付の除外設定を確認してください",
  full: "保存先の空き容量を確認してください",
  file: "画像本体をバックアップで補ってください",
  pending: "画像本体の保存待ちです",
  failed: "画像本体の保存に失敗しました",
  interrupted: "画像本体の保存が中断しました",
};
const subjects = new Map([
  ["caption", "画像説明"],
  ["image", "画像ベクトル"],
  ["conversation", "会話"],
]);
function reason(code: string) {
  const [kind, detail] = code.split(".", 2);
  const subject = subjects.get(kind ?? "");
  const key = subject && detail ? detail : code;
  const message =
    (Object.hasOwn(guide, key) ? guide[key] : undefined) ?? "構築状況を確認してください";
  return subject ? subject + " · " + message : message;
}
function History({ job, first }: { job: VectorJob; first: boolean }) {
  const { guilds, vectors: v } = useBackfill();
  const [open, setOpen] = useState(first);
  const resume = job.state === "interrupted";
  const repair = job.state === "partial" && job.targets.some((t) => t.missing);
  const label =
    v.busy === job.id
      ? "送信中…"
      : resume
        ? "再開する"
        : v.retry === job.id
          ? "再送する"
          : "不足分を補う";
  return (
    <Report
      open={open}
      setOpen={setOpen}
      heading={
        <>
          <time>{stamp(job.requestedAt)}</time>
          <span className="job-line">
            <strong data-state={job.state}>
              <CrossfadeText>{state[job.state]}</CrossfadeText>
            </strong>
            {job.limit === null ? "全期間" : `各${job.limit}投稿`}
          </span>
        </>
      }
    >
      <div className="vector-report">
        <CrossfadeText>{job.reason ? reason(job.reason) : ""}</CrossfadeText>
        {job.targets.map((t) => (
          <div key={t.channelId}>
            <span>{location(guilds, t)}</span>
            <small>
              <CrossfadeText>{`${t.done && !t.missing ? "完了 · " : ""}生成 ${t.generated}件 · 不足 ${t.missing}件`}</CrossfadeText>
            </small>
            <small>
              <CrossfadeText>{t.reasons.map(reason).join(" / ")}</CrossfadeText>
            </small>
          </div>
        ))}
        <small>生成数は会話・画像・画像説明の合計です。</small>
        <div className="fold" inert={!resume && !repair} aria-hidden={!resume && !repair}>
          <div>
            <small>
              <CrossfadeText>
                {repair ? "不足のある場所と配下のスレッドを全期間で確認します。" : ""}
              </CrossfadeText>
            </small>
            <button
              type="button"
              className="action"
              disabled={!!v.busy || (!resume && !repair)}
              onClick={() => void v.run(resume ? "resume" : "repair", job)}
              aria-label={label}
            >
              <RotateCw size={14} />
              <CrossfadeText>{label}</CrossfadeText>
            </button>
          </div>
        </div>
      </div>
    </Report>
  );
}
export function VectorPanel() {
  const { vectors: v } = useBackfill();
  const [visited, setVisited] = useState(false);
  if (v.active && !visited) setVisited(true);
  return (
    <div className="management-pane manual vectors" aria-hidden={!v.active} inert={!v.active}>
      {visited && <VectorControls />}
    </div>
  );
}
function VectorControls() {
  const { vectors: v, guilds } = useBackfill();
  const auto = v.automatic;
  const disabled = !!v.busy || !v.total;
  const build = v.busy === "build" ? "送信中…" : v.retry === "build" ? "再送する" : "構築を開始";
  const last = v.jobs.find((j) => j.state === "completed");
  return (
    <>
      <div className="vector-mode" data-auto={auto}>
        <button type="button" aria-pressed={auto} onClick={() => v.setAutomatic(true)}>
          自動更新
        </button>
        <button type="button" aria-pressed={!auto} onClick={() => v.setAutomatic(false)}>
          手動構築
        </button>
      </div>
      <div className="scroll">
        <section>
          <div className="target-summary">
            <strong>
              <CrossfadeText>
                {v.total ? `${v.total}か所を選択` : "左の一覧で場所を選択"}
              </CrossfadeText>
            </strong>
            <button type="button" className="subtle" onClick={v.clear} disabled={disabled}>
              選択解除
            </button>
          </div>
          <p className="vector-note">
            <CrossfadeText>
              {auto
                ? "変更から約1時間後に更新します。以前の投稿は手動で構築してください。"
                : "保存済みの会話と画像から不足分を作ります。Discordから再取得しません。"}
            </CrossfadeText>
          </p>
          <div className="fold" aria-hidden={!auto} inert={!auto}>
            <div>
              <div className="vector-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={disabled}
                  onClick={() => void v.run("enable")}
                >
                  <CrossfadeText>{v.busy === "enable" ? "保存中…" : "有効にする"}</CrossfadeText>
                </button>
                <button
                  type="button"
                  className="subtle"
                  disabled={disabled}
                  onClick={() => void v.run("disable")}
                >
                  <CrossfadeText>{v.busy === "disable" ? "保存中…" : "無効にする"}</CrossfadeText>
                </button>
              </div>
            </div>
          </div>
          <div className="fold" aria-hidden={auto} inert={auto}>
            <div>
              <fieldset disabled={!!v.busy}>
                <legend className="sr-only">構築する範囲</legend>
                <RadioChoice
                  name="全期間"
                  value="all"
                  group="vectors"
                  checked={!v.limited}
                  change={() => v.changeLimit(false)}
                >
                  保存済みの全期間を対象にします
                </RadioChoice>
                <RadioChoice
                  name="件数指定"
                  value="limited"
                  group="vectors"
                  checked={v.limited}
                  change={() => v.changeLimit(true)}
                >
                  場所ごとに新しい未構築の投稿から
                </RadioChoice>
              </fieldset>
              <div className="fold" aria-hidden={!v.limited} inert={!v.limited}>
                <div>
                  <TextField
                    label="各対象の未構築投稿数"
                    unit="件"
                    inputMode="numeric"
                    value={v.count}
                    hint="投稿を含む会話と画像を補います"
                    error={v.error}
                    disabled={!!v.busy}
                    onChange={(e) => v.changeCount(e.currentTarget.value)}
                  />
                </div>
              </div>
              <button
                className="primary"
                type="button"
                aria-label={build}
                disabled={disabled || !!v.error}
                onClick={() => void v.run("build")}
              >
                <Layers size={15} />
                <CrossfadeText>{build}</CrossfadeText>
              </button>
            </div>
          </div>
        </section>
        <section className="reports">
          <div className="report-heading">
            <h3>
              <CrossfadeText>
                {v.problem
                  ? "接続を再確認しています"
                  : !v.ready
                    ? "確認中…"
                    : auto
                      ? `自動更新中 · ${v.updates.length}か所`
                      : `構築履歴 · ${v.jobs.length}件`}
              </CrossfadeText>
            </h3>
            <button
              type="button"
              className="subtle"
              aria-label="構築状況を更新"
              onClick={v.refresh}
            >
              <RotateCw size={14} />
            </button>
          </div>
          <div className="fold" inert={!auto} aria-hidden={!auto}>
            <div>
              {v.updates.map((t) => (
                <div key={t.channelId} className="report enter">
                  {location(guilds, t)}
                  <small>
                    <CrossfadeText>{`待機 ${t.waiting} · 処理中 ${t.running} · 要補完 ${t.manual}`}</CrossfadeText>
                  </small>
                  <small>
                    <CrossfadeText>
                      {[
                        t.reason ? reason(t.reason) : "",
                        ...t.reasons.map((r) => reason(r.code) + `（${r.count}件）`),
                      ]
                        .filter(Boolean)
                        .join(" / ")}
                    </CrossfadeText>
                  </small>
                </div>
              ))}
              <p>
                <CrossfadeText>
                  {v.updates.some((t) => t.manual)
                    ? "要補完の場所を手動構築で選んでください。"
                    : !v.updates.length && v.ready
                      ? "有効な場所がここに表示されます。"
                      : ""}
                </CrossfadeText>
              </p>
            </div>
          </div>
          <div className="fold" inert={auto} aria-hidden={auto}>
            <div>
              <p>
                <CrossfadeText>
                  {last
                    ? "前回成功した依頼 · " + stamp(last.requestedAt)
                    : !v.jobs.length && v.ready
                      ? "構築の進捗をここで確認できます。"
                      : ""}
                </CrossfadeText>
              </p>
              {v.jobs.map((job, i) => (
                <History key={job.id} job={job} first={i === 0} />
              ))}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
