import type { Channel, Guild } from "@casru/api-client";
import { X } from "lucide-react";
import { useState } from "react";
import { CrossfadeText } from "../components/CrossfadeText";
import { RadioChoice } from "../components/RadioChoice";
import { Switch } from "../components/switch";
import { AttachmentSettings } from "./AttachmentSettings";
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
  open: boolean;
  busy: boolean;
  fail: (error: unknown) => void;
  close: () => void;
  enable: (enabled: boolean) => void;
  change: (rule: Channel["rule"]) => void;
};
export function Settings({ guild, node, open, busy, fail, close, enable, change }: Props) {
  const { manual, setManual, vectors, showVectors } = useBackfill();
  const { exportMode, setExportMode, exporter, startExport } = useExport();
  // Keep the outgoing labels and underline in place while the second row collapses.
  const [tabs, setTabs] = useState({ vectors: false, auto: true });
  const automatic = vectors.active ? vectors.automatic : !manual;
  if (!exportMode && (tabs.vectors !== vectors.active || tabs.auto !== automatic))
    setTabs({ vectors: vectors.active, auto: automatic });
  const parent = guild.nodes.find((n) => n.id === node.parentId);
  return (
    <aside className="settings" inert={!open} aria-label="保存設定">
      <header>
        <div className="management-mode" data-vectors={vectors.active} data-export={exportMode}>
          <button
            type="button"
            aria-pressed={!vectors.active && !exportMode}
            onClick={() => {
              if (vectors.active || exportMode) {
                setExportMode(false);
                setManual(false);
              }
            }}
          >
            バックアップ
          </button>
          <button
            type="button"
            aria-pressed={vectors.active}
            onClick={() => {
              if (!vectors.active) {
                setExportMode(false);
                showVectors();
                vectors.setAutomatic(true);
              }
            }}
          >
            ベクトル化
          </button>
          <button type="button" aria-pressed={exportMode} onClick={() => setExportMode(true)}>
            書き出し
          </button>
        </div>
        <button type="button" onClick={close} aria-label="保存設定を閉じる">
          <X size={17} />
        </button>
      </header>

      <div className="fold" aria-hidden={exportMode} inert={exportMode}>
        <div>
          <div className="vector-mode" data-auto={tabs.auto}>
            {[true, false].map((auto) => {
              const label = tabs.vectors
                ? auto
                  ? "自動更新"
                  : "手動構築"
                : auto
                  ? "保存設定"
                  : "手動取得";
              return (
                <button
                  key={String(auto)}
                  type="button"
                  aria-label={label}
                  aria-pressed={auto === tabs.auto}
                  onClick={() => (vectors.active ? vectors.setAutomatic(auto) : setManual(!auto))}
                >
                  <CrossfadeText>{label}</CrossfadeText>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div
        className="management-content"
        data-mode={
          exportMode ? "export" : manual ? "manual" : vectors.active ? "vectors" : "settings"
        }
      >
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
                        {value === "inherit" && !parent ? "既定では全件を保存します" : description}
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
          <AttachmentSettings fail={fail} />
        </div>
        <ManualPanel />
        <VectorPanel guild={guild} node={node} />
        <ExportPanel
          view={exporter.snapshot()}
          start={() => void startExport()}
          active={exportMode}
        />
      </div>
    </aside>
  );
}
