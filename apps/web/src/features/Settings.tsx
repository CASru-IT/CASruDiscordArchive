import type { Channel, Guild } from "@casru/api-client";
import { Check, SlidersHorizontal, X } from "lucide-react";
import { CrossfadeText } from "../components/CrossfadeText";
import { Switch } from "../components/switch";
import { CaptureStatus } from "./CaptureStatus";
import { ChannelIcon } from "./ChannelIcon";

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
  close: () => void;
  enable: (enabled: boolean) => void;
  change: (rule: Channel["rule"]) => void;
};
export function Settings({ guild, node, open, busy, close, enable, change }: Props) {
  const parent = guild.nodes.find((n) => n.id === node.parentId);
  return (
    <aside className="settings" inert={!open} aria-label="保存設定">
      <header>
        <SlidersHorizontal size={16} />
        <h2>保存設定</h2>
        <button type="button" onClick={close} aria-label="保存設定を閉じる">
          <X size={17} />
        </button>
      </header>
      <div className="scroll">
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
          <div className="fold" inert={node.kind === "thread"} aria-hidden={node.kind === "thread"}>
            <div>
              <fieldset disabled={busy || node.kind === "thread"}>
                <legend className="sr-only">保存ルール</legend>
                {choices.map(([value, name, description]) => (
                  <label key={value} className="choice">
                    <input
                      className="sr-only"
                      type="radio"
                      name="rule"
                      value={value}
                      checked={node.rule === value}
                      onChange={() => change(value)}
                    />
                    <span>
                      <b>{name}</b>
                      <small>
                        <CrossfadeText>
                          {value === "inherit" && !parent
                            ? "既定では全件を保存します"
                            : description}
                        </CrossfadeText>
                      </small>
                    </span>
                    <span className="radio">
                      <Check size={11} strokeWidth={3} />
                    </span>
                  </label>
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
    </aside>
  );
}
