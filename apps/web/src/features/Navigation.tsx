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
  Pause,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Capacity } from "../client";
import { CrossfadeText } from "../components/CrossfadeText";
import { AttachmentSettings } from "./AttachmentSettings";
import { useBackfill } from "./backfill/Backfill";
import { activeTargets, Period, type Target } from "./backfill/Period";
import { captureNames } from "./CaptureStatus";
import { Credentials } from "./Credentials";
import { DiscordImage } from "./DiscordImage";
import { useExport } from "./export/ExportContext";
import { TargetCheck as ControlledTargetCheck } from "./TargetCheck";
import { UpdateDialog } from "./UpdateDialog";

const stages = {
  normal: "",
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
  const bytes = data?.archiveBytes;
  const label = bytes == null ? "— GiB" : `${(bytes / 2 ** 30).toFixed(2)} GiB`;
  const status = data ? stages[data.level] : data === null ? "容量を確認できません" : "";
  return (
    <div
      className="capacity"
      role="status"
      aria-atomic="true"
      data-level={data?.level}
      title="アーカイブの使用量（DB・添付・検索索引の合計）"
    >
      <CrossfadeText>{label}</CrossfadeText>
      <div className="fold" aria-hidden={!status}>
        <div>
          <CrossfadeText>{status}</CrossfadeText>
        </div>
      </div>
    </div>
  );
}

export function Servers({
  fail,
  guilds,
  active,
  select,
}: {
  guilds: Guild[];
  active: Guild | undefined;
  fail: ((error: unknown) => void) | undefined;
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
            aria-current={active?.id === guild.id}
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
      <UpdateDialog />
      {fail && <AttachmentSettings fail={fail} />}
    </nav>
  );
}

function RowStatus({
  node,
  target,
  vector,
}: {
  node: Channel;
  target: Target | undefined;
  vector: boolean | undefined;
}) {
  const locked = !node.accessible || node.decision === "denied";
  const saving = node.decision === "included";
  const paused = !target && !locked && (!saving || vector === false);
  return (
    <span
      className="row-status"
      aria-hidden="true"
      data-partial={saving && vector === false}
      data-hint={paused ? description(node, target, vector) : undefined}
      title={target || paused ? "" : captureNames[locked ? "denied" : node.decision]}
    >
      <Period target={target} />
      <LockKeyhole size={14} data-visible={!target && locked} />
      <Pause size={11} fill="currentColor" strokeWidth={1} data-visible={paused} />
    </span>
  );
}

function description(node: Channel, target: Target | undefined, vector: boolean | undefined) {
  if (!target && node.accessible && node.decision === "included" && vector === false)
    return "新着を保存中・ベクトル化の自動構築はオフ";
  if (!target && node.accessible && node.decision !== "denied" && node.decision !== "included") {
    const backup =
      node.decision === "excluded"
        ? "バックアップ対象外"
        : node.decision === "unknown"
          ? "階層不明で保存停止中"
          : "バックアップ停止中";
    return vector === undefined
      ? backup
      : backup + (vector ? "・ベクトル化の自動構築はオン" : "・ベクトル化の自動構築はオフ");
  }
  if (!target) return captureNames[node.accessible ? node.decision : "denied"];
  return `${node.kind === "category" ? "配下の" : ""}手動取得中・期間の${target.periodPercent}%`;
}

function TargetCheck({
  guild,
  node,
  exportMode,
  exporter,
  view,
  tree,
  manual,
}: {
  guild: Guild;
  node?: Channel;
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
        label={`${node?.name ?? guild.name + "全体"}を構築`}
        visible={!v.automatic}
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
      visible={exportMode || manual.visible}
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
  end = logout,
}: {
  guild: Guild;
  selected: Channel;
  select: (node: Channel) => void;
  logout: () => void;
  end?: () => void;
}) {
  const [closed, setClosed] = useState<string[]>([]);
  const { exportMode, exporter } = useExport();
  const manual = useBackfill();
  const policy = manual.vectors.policies.find((p) => p.guildId === guild.id);
  const vectorIds = new Set(
    manual.vectors.updates.filter((t) => t.guildId === guild.id).map((t) => t.channelId),
  );
  if (policy?.enabled) {
    const excluded = new Set(
      policy.overrides.filter((r) => r.rule === "exclude").map((r) => r.nodeId),
    );
    for (const n of guild.nodes)
      if (n.kind === "category" && !excluded.has(n.id)) vectorIds.add(n.id);
  }
  const vectorEnabled = (id: string) =>
    manual.vectors.settingsLoaded ? vectorIds.has(id) : undefined;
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
  const checkProps = { guild, exportMode, exporter, view, tree, manual };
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
          aria-description={description(node, target, vectorEnabled(node.id))}
        >
          <Icon size={17} />
          <span className="truncate">{node.name}</span>
          <RowStatus node={node} vector={vectorEnabled(node.id)} target={target} />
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
                  aria-description={description(node, current, vectorEnabled(node.id))}
                  title={node.name}
                  onClick={() => select(node)}
                >
                  <span className="truncate">{node.name}</span>
                  <RowStatus node={node} vector={vectorEnabled(node.id)} target={current} />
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
        <div>
          管理者
          <CapacityNotice />
        </div>
        <Credentials end={end} />
        <button type="button" onClick={logout} aria-label="ログアウト" title="ログアウト">
          <LogOut size={16} />
        </button>
      </footer>
    </aside>
  );
}
