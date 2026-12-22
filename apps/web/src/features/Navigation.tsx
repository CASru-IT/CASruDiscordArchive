import type { Channel, Guild } from "@casru/api-client";
import { coverage } from "@casru/backfill";
import {
  Aperture,
  Boxes,
  ChevronDown,
  Hash,
  Layers,
  LockKeyhole,
  LogOut,
  MessagesSquare,
  Orbit,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import { CrossfadeText } from "../components/CrossfadeText";
import { useBackfill } from "./backfill/Backfill";
import { useExport } from "./export/ExportContext";
import { TargetCheck as ControlledTargetCheck } from "./TargetCheck";

export function Servers({
  guilds,
  active,
  select,
}: {
  guilds: Guild[];
  active: Guild;
  select: (guild: Guild) => void;
}) {
  const icons = [Orbit, Aperture, Boxes, Layers];
  return (
    <nav className="servers" aria-label="サーバー">
      <img src="/mark.svg" alt="CASru Discord Archive" />
      {guilds.map((guild, index) => {
        const Icon = icons[index % icons.length] ?? Orbit;
        return (
          <button
            type="button"
            key={guild.id}
            aria-label={guild.name}
            aria-current={active.id === guild.id}
            onClick={() => select(guild)}
          >
            <Icon size={22} />
            <span>{guild.name}</span>
          </button>
        );
      })}
    </nav>
  );
}

function RuleMark({ rule }: { rule: Channel["rule"] }) {
  return (
    <i
      className={rule}
      role="img"
      aria-hidden={rule === "inherit"}
      aria-label={rule === "include" ? "例外" : "除外"}
    />
  );
}

function TargetCheck({
  guild,
  node,
  open,
  exportMode,
  exporter,
  view,
  tree,
  manual,
}: {
  guild: Guild;
  node?: Channel;
  open: boolean;
  exportMode: boolean;
  exporter: ReturnType<typeof useExport>["exporter"];
  view: ReturnType<ReturnType<typeof useExport>["exporter"]["snapshot"]>;
  tree: ReturnType<typeof coverage> | undefined;
  manual: ReturnType<typeof useBackfill>;
}) {
  const id = node?.id ?? null;
  const inherited = id !== null && tree?.inherited.has(id) === true;
  return (
    <ControlledTargetCheck
      label={`${node?.name ?? `${guild.name}全体`}${exportMode ? "を書き出す" : "を取得"}`}
      visible={exportMode ? open : manual.visible}
      inherited={inherited}
      checked={inherited || !!tree?.selected.has(id)}
      disabled={inherited || (exportMode ? view.pending : !!manual.busy)}
      toggle={() => (exportMode ? exporter.toggle(guild.id, id) : manual.toggle(guild.id, id))}
    />
  );
}

export function Channels({
  guild,
  selected,
  select,
  logout,
  open,
}: {
  guild: Guild;
  selected: Channel;
  select: (node: Channel) => void;
  logout: () => void;
  open: boolean;
}) {
  const [closed, setClosed] = useState<string[]>([]);
  const { exportMode, exporter } = useExport();
  const manual = useBackfill();
  const view = exporter.snapshot();
  const tree = exportMode
    ? coverage(
        guild,
        view.selection.filter((item) => item.guildId === guild.id),
      )
    : manual.summary.tree.get(guild.id);
  const checkProps = { guild, open, exportMode, exporter, view, tree, manual };
  function row(node: Channel) {
    const Icon = node.kind === "thread" ? MessagesSquare : Hash;
    return (
      <div className="target-row" key={node.id}>
        <button
          type="button"
          className={`tree-row ${node.kind}`}
          onClick={() => select(node)}
          aria-current={node.id === selected.id}
          aria-label={node.name}
        >
          <Icon size={17} />
          <span className="truncate">{node.name}</span>
          {!node.accessible ? (
            <LockKeyhole size={13} aria-label="権限なし" />
          ) : (
            <RuleMark rule={node.rule} />
          )}
        </button>
        <TargetCheck {...checkProps} node={node} />
      </div>
    );
  }
  const children = (id: string | null) => guild.nodes.filter((node) => node.parentId === id);
  function branch(channel: Channel) {
    return (
      <div key={channel.id}>
        {row(channel)}
        {children(channel.id).map(row)}
      </div>
    );
  }
  return (
    <aside className="channels">
      <header>
        <h1 className="truncate">
          <CrossfadeText>{guild.name}</CrossfadeText>
        </h1>
        <span className="local">LOCAL</span>
        <TargetCheck {...checkProps} />
      </header>
      <nav className="scroll" aria-label="チャンネル">
        {children(null).map((node) => {
          if (node.kind !== "category") return branch(node);
          const open = !closed.includes(node.id);
          return (
            <section key={node.id} className="category-block">
              <div className="category">
                <button
                  type="button"
                  aria-label={node.name + (open ? "を閉じる" : "を開く")}
                  aria-expanded={open}
                  onClick={() =>
                    setClosed(open ? [...closed, node.id] : closed.filter((id) => id !== node.id))
                  }
                >
                  <ChevronDown size={14} />
                </button>
                <button
                  type="button"
                  aria-label={node.name}
                  aria-current={selected.id === node.id}
                  onClick={() => select(node)}
                >
                  {node.name}
                  <RuleMark rule={node.rule} />
                </button>
                <TargetCheck {...checkProps} node={node} />
              </div>
              <div className="fold" aria-hidden={!open} inert={!open}>
                <div>{children(node.id).map(branch)}</div>
              </div>
            </section>
          );
        })}
      </nav>
      <footer>
        <ShieldCheck size={18} />
        管理者
        <button type="button" onClick={logout} aria-label="ログアウト" title="ログアウト">
          <LogOut size={16} />
        </button>
      </footer>
    </aside>
  );
}
