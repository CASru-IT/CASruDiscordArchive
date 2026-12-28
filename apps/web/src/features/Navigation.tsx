import type { Channel, Guild } from "@casru/api-client";
import { coverage } from "@casru/backfill";
import {
  Aperture,
  Boxes,
  ChevronDown,
  HardDrive,
  Hash,
  Layers,
  LockKeyhole,
  LogOut,
  MessagesSquare,
  Orbit,
  Pause,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Capacity } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { useBackfill } from "./backfill/Backfill";
import { activeTargets, Period, type Target } from "./backfill/Period";
import { captureNames } from "./CaptureStatus";
import { DiscordImage } from "./DiscordImage";
import { useExport } from "./export/ExportContext";
import { TargetCheck as ControlledTargetCheck } from "./TargetCheck";

const places = { db: "データベース", attachments: "添付", search: "検索索引" };
const stages = {
  normal: "空き容量は十分です",
  warning: "空き容量が少なくなっています",
  text: "添付の保存・手動取得を停止中",
  stop: "新規取得を停止中",
};
function CapacityNotice() {
  const [data, setData] = useState<Capacity | null>();
  useEffect(() => {
    let closed = false;
    let timer: number;
    async function refresh() {
      const next = await api.capacity().catch(() => null);
      if (closed) return;
      setData(next);
      timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, []);
  const label = data
    ? `${places[data.source]}　${data.used === null ? "計測不能" : `${Math.floor(data.used)}% 使用`}`
    : "保存先の容量";
  const status = data ? stages[data.level] : data === null ? "容量を確認できません" : "確認中…";
  return (
    <div className="capacity" role="status" aria-atomic="true" data-level={data?.level}>
      <HardDrive size={15} />
      <CrossfadeText>{label}</CrossfadeText>
      <CrossfadeText>{status}</CrossfadeText>
    </div>
  );
}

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
            {guild.icon && (
              <DiscordImage key={guild.icon} path={`icons/${guild.id}/${guild.icon}`} />
            )}
            <span>{guild.name}</span>
          </button>
        );
      })}
    </nav>
  );
}

function RowStatus({ node, target }: { node: Channel; target: Target | undefined }) {
  const locked = !node.accessible || node.decision === "denied";
  return (
    <span
      className="row-status"
      aria-hidden="true"
      title={target ? undefined : captureNames[locked ? "denied" : node.decision]}
    >
      <Period target={target} />
      <LockKeyhole size={14} data-visible={!target && locked} />
      <Pause
        size={11}
        fill="currentColor"
        strokeWidth={1}
        data-visible={!target && !locked && node.decision !== "included"}
      />
    </span>
  );
}

function description(node: Channel, target: Target | undefined) {
  if (!target) return captureNames[node.accessible ? node.decision : "denied"];
  return `${node.kind === "category" ? "配下の" : ""}手動取得中・期間の${target.periodPercent}%`;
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
  if (!exportMode && manual.vectors.active) {
    const v = manual.vectors;
    return (
      <ControlledTargetCheck
        label={`${node?.name ?? guild.name + "全体"}を${v.automatic ? "自動更新" : "構築"}`}
        visible={open}
        inherited={inherited}
        checked={inherited || !!tree?.selected.has(id)}
        disabled={inherited || !!v.busy}
        toggle={() => v.toggle(guild.id, id)}
      />
    );
  }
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
  const targets = activeTargets(manual.progress.jobs, guild);
  const view = exporter.snapshot();
  const tree = exportMode
    ? coverage(
        guild,
        view.selection.filter((item) => item.guildId === guild.id),
      )
    : manual.vectors.active
      ? manual.vectors.tree.get(guild.id)
      : manual.summary.tree.get(guild.id);
  const checkProps = { guild, open, exportMode, exporter, view, tree, manual };
  function row(node: Channel) {
    const target = targets.get(node.id);
    const Icon = node.kind === "thread" ? MessagesSquare : Hash;
    return (
      <div className="target-row" key={node.id}>
        <button
          type="button"
          className={`tree-row ${node.kind}`}
          onClick={() => select(node)}
          aria-current={node.id === selected.id}
          aria-label={node.name}
          title={node.name}
          aria-description={description(node, target)}
        >
          <Icon size={17} />
          <span className="truncate">{node.name}</span>
          <RowStatus node={node} target={target} />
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
        <span className="local">{guild.discord ? "DISCORD" : "LOCAL"}</span>
        <TargetCheck {...checkProps} />
      </header>
      <nav className="scroll" aria-label="チャンネル">
        {children(null).map((node) => {
          if (node.kind !== "category") return branch(node);
          const open = !closed.includes(node.id);
          const current = open ? undefined : targets.get(node.id);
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
                  aria-description={description(node, current)}
                  title={node.name}
                  onClick={() => select(node)}
                >
                  <span className="truncate">{node.name}</span>
                  <RowStatus node={node} target={current} />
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
      <CapacityNotice />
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
