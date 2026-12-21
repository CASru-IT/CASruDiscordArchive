import type { Channel, Guild } from "@casru/api-client";
import { Check, Folder, Hash, MessagesSquare, SlidersHorizontal, X } from "lucide-react";
import { Switch } from "../components/switch";

export const statusName = {
  disabled: "保存停止中",
  included: "保存対象",
  excluded: "保存対象外",
  denied: "権限なし",
  unknown: "階層不明",
};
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
  const Icon = node.kind === "category" ? Folder : node.kind === "channel" ? Hash : MessagesSquare;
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
          <p>有効にした時点から、{guild.name} の新しい投稿を記録します。</p>
        </section>
        <section key={node.id} className="enter">
          <h3>{{ channel: "チャンネル", category: "カテゴリ", thread: "スレッド" }[node.kind]}</h3>
          <div className="setting-line">
            <Icon size={16} />
            <strong className="truncate">{node.name}</strong>
          </div>
          {node.kind === "thread" ? (
            <p>親チャンネル「{parent?.name}」の設定に従います。</p>
          ) : (
            <fieldset disabled={busy}>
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
                      {value === "inherit" && !parent ? "既定では全件を保存します" : description}
                    </small>
                  </span>
                  <span className="radio">
                    <Check size={11} strokeWidth={3} />
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="effective">
            現在の判定
            <span className={node.decision}>
              <i />
              {statusName[node.decision]}
            </span>
          </div>
          {!node.accessible && <p>Botに閲覧権限がありません。</p>}
        </section>
      </div>
    </aside>
  );
}
