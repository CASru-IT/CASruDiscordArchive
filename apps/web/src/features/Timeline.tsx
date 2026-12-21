import type { Channel, Guild } from "@casru/api-client";
import { PanelRight } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { CrossfadeText } from "../components/CrossfadeText";
import { ChannelIcon } from "./ChannelIcon";
import { Simulation } from "./Simulation";
import { useConversation } from "./useConversation";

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
  const { rows, pending, note, simulate } = useConversation(guild.id, node, fail);
  const list = useMessageList(rows?.at(-1)?.id);
  const summary =
    node.kind === "category"
      ? "カテゴリの保存設定は、配下のチャンネルに引き継がれます。"
      : rows?.length
        ? "最新100件までのアーカイブ"
        : node.decision === "disabled"
          ? "「新着を保存」を有効にすると、ここに投稿が記録されます。"
          : "保存済みの投稿はありません。";
  return (
    <main className="timeline">
      <header>
        <ChannelIcon kind={node.kind} size={19} />
        <h2 className="truncate">
          <CrossfadeText>{node.name}</CrossfadeText>
        </h2>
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
      <div className="scroll conversation">
        <div ref={list} className="message-list">
          <div className="intro">
            <div className="large-icon">
              <ChannelIcon kind={node.kind} size={28} />
            </div>
            <h2>
              <CrossfadeText>{node.name}</CrossfadeText>
            </h2>
            <p>
              <CrossfadeText>{summary}</CrossfadeText>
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
        </div>
      </div>
      <Simulation node={node} ready={!!rows} pending={pending} note={note} simulate={simulate} />
    </main>
  );
}

// Short conversations are anchored to the bottom. Ease the change in height
// without retaining any previous message text or moving a scrolled history.
function useMessageList(latest: string | undefined) {
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef(0);
  useLayoutEffect(() => {
    const content = list.current;
    const viewport = content?.parentElement;
    if (!content || !viewport) return;
    const before = previous.current;
    const height = content.offsetHeight;
    previous.current = height;
    if (latest) viewport.scrollTop = viewport.scrollHeight;
    if (!before || Math.max(before, height) > viewport.clientHeight || before === height) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const transform = getComputedStyle(content).transform;
    const remaining = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
    content.animate(
      [
        { transform: `translateY(${height - before + remaining}px)` },
        { transform: "translateY(0)" },
      ],
      { duration: 160, easing: "cubic-bezier(0.2, 0.7, 0.25, 1)" },
    );
  }, [latest]);
  return list;
}
