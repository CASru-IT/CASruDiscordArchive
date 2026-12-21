import type { Channel, Guild } from "@casru/api-client";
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

export function Channels({
  guild,
  selected,
  select,
  logout,
}: {
  guild: Guild;
  selected: Channel;
  select: (node: Channel) => void;
  logout: () => void;
}) {
  const [closed, setClosed] = useState<string[]>([]);
  function row(node: Channel) {
    const Icon = node.kind === "thread" ? MessagesSquare : Hash;
    return (
      <button
        type="button"
        key={node.id}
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
          node.rule !== "inherit" && (
            <i
              role="img"
              className={node.rule}
              aria-label={node.rule === "include" ? "例外" : "除外"}
            />
          )
        )}
      </button>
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
        <h1 className="truncate">{guild.name}</h1>
        <span className="local">LOCAL</span>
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
                  {node.rule === "exclude" && (
                    <i role="img" className="exclude" aria-label="除外" />
                  )}
                </button>
              </div>
              <div className="channel-group" data-open={open} inert={!open}>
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
