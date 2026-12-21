import type { Channel, Guild, Message } from "@casru/api-client";
import { Folder, Hash, MessagesSquare, PanelRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../client";
import { Simulation } from "./Simulation";

type Props = {
  guild: Guild;
  node: Channel;
  open: boolean;
  toggle: () => void;
  fail: (error: unknown) => void;
};

const time = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
export function Timeline({ guild, node, open, toggle, fail }: Props) {
  const [rows, setRows] = useState<Message[]>();
  const end = useRef<HTMLDivElement>(null);
  const isCategory = node.kind === "category";
  const Icon = isCategory ? Folder : node.kind === "thread" ? MessagesSquare : Hash;
  const latest = rows?.at(-1)?.id;
  useEffect(() => {
    if (isCategory) return;
    let current = true;
    async function load() {
      try {
        const messages = await api.messages(guild.id, node.id);
        if (current) setRows(messages);
      } catch (error) {
        if (current) fail(error);
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [isCategory, guild.id, node.id, fail]);
  useEffect(() => {
    if (latest) end.current?.scrollIntoView({ block: "nearest" });
  }, [latest]);
  return (
    <main className="timeline">
      <header>
        <Icon size={19} />
        <h2 className="truncate">{node.name}</h2>
        <button
          type="button"
          aria-label="保存設定を切り替える"
          title="保存設定"
          aria-expanded={open}
          onClick={toggle}
        >
          <PanelRight size={18} />
        </button>
      </header>
      <div className="scroll conversation enter">
        <div className="intro">
          <div className="large-icon">
            <Icon size={28} />
          </div>
          <h2>{node.name}</h2>
          <p>
            {isCategory
              ? "カテゴリの保存設定は、配下のチャンネルに引き継がれます。"
              : rows?.length === 0
                ? node.decision === "disabled"
                  ? "「新着を保存」を有効にすると、ここに投稿が記録されます。"
                  : "保存済みの投稿はありません。"
                : "最新100件までのアーカイブ"}
          </p>
        </div>
        {rows?.map((row) => (
          <article data-message-id={row.id} key={row.id} className="enter">
            <span className="avatar" aria-hidden="true">
              {row.author.slice(0, 1)}
            </span>
            <div>
              <b>{row.author}</b>
              <time dateTime={row.createdAt}>{time.format(new Date(row.createdAt))}</time>
              {row.edited && <small>編集済み</small>}
              {row.deletedAt && <small>削除済み</small>}
              <p>{row.content}</p>
            </div>
          </article>
        ))}
        <div ref={end} />
      </div>
      {!isCategory && (
        <Simulation
          key={node.decision}
          guild={guild}
          node={node}
          ready={!!rows}
          update={setRows}
          fail={fail}
        />
      )}
    </main>
  );
}
