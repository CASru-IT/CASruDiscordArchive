import type { Channel, Guild } from "@casru/api-client";
import { useState } from "react";
import { CrossfadeText } from "../components/CrossfadeText";
import { RadioChoice } from "../components/RadioChoice";
import { Switch } from "../components/switch";
import { useBackfill } from "./backfill/Backfill";
import { ManualPanel } from "./backfill/ManualPanel";
import { VectorPanel } from "./backfill/VectorPanel";
import { CaptureStatus } from "./CaptureStatus";
import { ChannelIcon } from "./ChannelIcon";
import { useExport } from "./export/ExportContext";
import { ExportPanel } from "./export/ExportPanel";

const choices = [
  ["inherit", "上位に従う", "親の設定を引き継ぎます"],
  ["exclude", "除外する", "新着を保存しません"],
  ["include", "例外として保存", "上位の除外より優先します"],
] as const;

type Props = {
  guild: Guild;
  node: Channel;
  busy: boolean;
  enable: (enabled: boolean) => void;
  change: (rule: Channel["rule"]) => void;
};
export function Settings({ guild, node, busy, enable, change }: Props) {
  const { manual, setManual, vectors, showVectors } = useBackfill();
  const { exportMode, setExportMode, exporter, startExport } = useExport();
  const current = exportMode ? 2 : vectors.active ? 1 : 0;
  function changeTab(next: number) {
    if (current === next) return;
    setExportMode(next === 2);
    if (next === 0) setManual(false);
    if (next === 1) {
      showVectors();
      vectors.setAutomatic(true);
    }
  }
  const [lastManual, setLastManual] = useState(false);
  if (current === 0 && manual !== lastManual) setLastManual(manual);
  const parent = guild.nodes.find((n) => n.id === node.parentId);
  return (
    <aside className="settings" aria-label="インスペクタ">
      <header>
        <div className="management-mode" data-vectors={vectors.active} data-export={exportMode}>
          <button
            type="button"
            aria-pressed={!vectors.active && !exportMode}
            onClick={() => changeTab(0)}
          >
            バックアップ
          </button>
          <button type="button" aria-pressed={vectors.active} onClick={() => changeTab(1)}>
            ベクトル化
          </button>
          <button type="button" aria-pressed={exportMode} onClick={() => changeTab(2)}>
            書き出し
          </button>
        </div>
      </header>

      <div className="settings-body" data-tab={current}>
        <div className="tab-page" inert={current !== 0} aria-hidden={current !== 0}>
          <ModeTabs automatic={!lastManual} select={(auto) => setManual(!auto)} />
          <div className="management-content" data-manual={lastManual}>
            <div
              className="scroll management-pane"
              inert={manual || exportMode || vectors.active}
              aria-hidden={manual || exportMode || vectors.active}
            >
              <section>
                <h3>サーバー</h3>
                <div className="setting-line">
                  <strong>新着を保存</strong>
                  <Switch
                    checked={!!guild.enabledSince}
                    onCheckedChange={enable}
                    disabled={busy}
                    aria-label="新着を保存"
                  />
                </div>
                <p>
                  <CrossfadeText>{`有効にした時点から、${guild.name} の新しい投稿を記録します。`}</CrossfadeText>
                </p>
              </section>
              <section>
                <h3>
                  <CrossfadeText>
                    {{ channel: "チャンネル", category: "カテゴリ", thread: "スレッド" }[node.kind]}
                  </CrossfadeText>
                </h3>
                <div className="setting-line">
                  <ChannelIcon kind={node.kind} size={16} />
                  <strong className="truncate">
                    <CrossfadeText>{node.name}</CrossfadeText>
                  </strong>
                </div>
                <div
                  className="fold"
                  inert={node.kind === "thread"}
                  aria-hidden={node.kind === "thread"}
                >
                  <div>
                    <fieldset disabled={busy || node.kind === "thread"}>
                      <legend className="sr-only">保存ルール</legend>
                      {choices.map(([value, name, description]) => (
                        <RadioChoice
                          key={value}
                          group="rule"
                          value={value}
                          name={name}
                          checked={node.rule === value}
                          change={() => change(value)}
                        >
                          <CrossfadeText>
                            {value === "inherit" && !parent
                              ? "既定では全件を保存します"
                              : description}
                          </CrossfadeText>
                        </RadioChoice>
                      ))}
                    </fieldset>
                  </div>
                </div>
                <div className="fold" aria-hidden={node.kind !== "thread"}>
                  <div>
                    <p>
                      <CrossfadeText>{`親チャンネル「${parent?.name ?? ""}」の設定に従います。`}</CrossfadeText>
                    </p>
                  </div>
                </div>
                <div className="effective">
                  現在の判定
                  <CaptureStatus decision={node.decision} />
                </div>
                <div className="fold" aria-hidden={node.accessible}>
                  <div>
                    <p>Botに閲覧権限がありません。</p>
                  </div>
                </div>
              </section>
            </div>
            <ManualPanel />
          </div>
        </div>
        <div className="tab-page" inert={current !== 1} aria-hidden={current !== 1}>
          <ModeTabs automatic={vectors.automatic} select={vectors.setAutomatic} vectors />
          <VectorPanel guild={guild} node={node} />
        </div>
        <ExportPanel
          view={exporter.snapshot()}
          start={() => void startExport()}
          active={exportMode}
        />
      </div>
    </aside>
  );
}

function ModeTabs({
  automatic,
  select,
  vectors = false,
}: {
  automatic: boolean;
  select: (auto: boolean) => void;
  vectors?: boolean;
}) {
  return (
    <div className="vector-mode" data-auto={automatic}>
      {[true, false].map((auto) => (
        <button
          key={String(auto)}
          type="button"
          aria-pressed={auto === automatic}
          onClick={() => select(auto)}
        >
          {vectors ? (auto ? "自動構築" : "手動構築") : auto ? "自動取得" : "手動取得"}
        </button>
      ))}
    </div>
  );
}
