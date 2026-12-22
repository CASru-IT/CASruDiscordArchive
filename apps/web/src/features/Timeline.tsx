import type { Channel, Erasure, Guild, Message } from "@casru/api-client";
import { History, PanelRight, Trash2 } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { CrossfadeText } from "../components/CrossfadeText";
import { useDialog } from "../components/Dialog";
import { LoadStatus } from "../components/LoadStatus";
import { ChannelIcon } from "./ChannelIcon";
import { EraseMessage } from "./EraseMessage";
import { MessageHistory } from "./MessageHistory";
import { Simulation } from "./Simulation";
import { Search } from "./search/Search";
import { useConversation } from "./useConversation";

type Props = {
  guilds: Guild[];
  select: (guild: Guild, node: Channel) => void;
  onUnauthorized: () => void;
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
export function Timeline({
  guilds,
  select,
  onUnauthorized,
  guild,
  node,
  open,
  toggle,
  fail,
}: Props) {
  const [showResults, setShowResults] = useState(false);
  const [target, setTarget] = useState<{ guildId: string; channelId: string; id: string }>();
  const highlight =
    target?.guildId === guild.id && target.channelId === node.id ? target.id : undefined;
  const [removedId, setRemovedId] = useState<{ id: string; sequence: number }>();
  const removeSearchHit = useCallback((id: string) => {
    setTarget((current) => (current?.id === id ? undefined : current));
    setRemovedId((previous) => ({ id, sequence: (previous?.sequence ?? 0) + 1 }));
  }, []);
  const { rows, pending, simulate, remove } = useConversation(
    guild.id,
    node,
    fail,
    highlight,
    removeSearchHit,
  );
  const list = useMessageList(rows?.at(-1)?.id, rows?.length);
  const conversation = useRef<HTMLDivElement>(null);
  const userMoved = useRef(false);
  useLayoutEffect(() => {
    if (target) userMoved.current = false;
  }, [target]);
  const restoreFocus = useRef(false);
  const centerTarget = useCallback(() => {
    if (!userMoved.current && highlight && rows?.some((row) => row.id === highlight))
      conversation.current
        ?.querySelector(`[data-message-id="${CSS.escape(highlight)}"]`)
        ?.scrollIntoView({ block: "center" });
  }, [highlight, rows]);
  useLayoutEffect(centerTarget, [centerTarget]);
  const latestCenterTarget = useRef(centerTarget);
  const latestShowResults = useRef(showResults);
  useLayoutEffect(() => {
    latestCenterTarget.current = centerTarget;
    latestShowResults.current = showResults;
  }, [centerTarget, showResults]);
  useLayoutEffect(() => {
    const element = conversation.current;
    if (!element) return;
    let expanding = false;
    const observer = new ResizeObserver(() => {
      if (expanding) latestCenterTarget.current();
    });
    const transitionRun = (event: TransitionEvent) => {
      if (
        event.target === element &&
        event.propertyName === "flex-grow" &&
        !latestShowResults.current
      ) {
        expanding = true;
        latestCenterTarget.current();
      }
    };
    const transitionStop = (event: TransitionEvent) => {
      if (event.target === element && event.propertyName === "flex-grow") {
        if (expanding) latestCenterTarget.current();
        expanding = false;
      }
    };
    const userInteraction = (event: Event) => {
      // Only a loaded conversation has a position the user can override.
      if (!event.isTrusted || !element.querySelector('[data-highlighted="true"]')) return;
      if (event.type === "focusin" && event.target === element) return;
      if (
        event instanceof KeyboardEvent &&
        !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
      )
        return;
      userMoved.current = true;
      expanding = false;
    };
    const interactions = ["wheel", "pointerdown", "touchstart", "keydown", "focusin"] as const;
    for (const event of interactions) element.addEventListener(event, userInteraction, true);
    observer.observe(element);
    element.addEventListener("transitionrun", transitionRun);
    element.addEventListener("transitionend", transitionStop);
    element.addEventListener("transitioncancel", transitionStop);
    return () => {
      observer.disconnect();
      for (const event of interactions) element.removeEventListener(event, userInteraction, true);
      element.removeEventListener("transitionrun", transitionRun);
      element.removeEventListener("transitionend", transitionStop);
      element.removeEventListener("transitioncancel", transitionStop);
    };
  }, []);
  function removed(id: string, result: Erasure | null) {
    removeSearchHit(id);
    restoreFocus.current = true;
    remove(id, result);
  }
  // The row and its modal must have left the DOM before the list can take focus.
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    if (rows) conversation.current?.focus({ preventScroll: true });
  }, [rows]);
  const summary =
    node.kind === "category"
      ? "カテゴリの保存設定は、配下のチャンネルに引き継がれます。"
      : node.decision === "disabled"
        ? "「新着を保存」をオンにすると、それ以降の投稿を記録します。"
        : "保存した投稿を最新100件まで表示します。";
  return (
    <main className="timeline" data-search-results={showResults}>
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
      <Search
        onModeChange={setShowResults}
        clearHighlight={() => setTarget(undefined)}
        guilds={guilds}
        guild={guild}
        node={node}
        select={select}
        onUnauthorized={onUnauthorized}
        openMessage={(guildId, channelId, id) => setTarget({ guildId, channelId, id })}
        removedId={removedId}
      />
      <section
        ref={conversation}
        inert={showResults}
        aria-hidden={showResults}
        className="scroll conversation"
        aria-label="メッセージ一覧"
        tabIndex={-1}
      >
        <div className="conversation-status" role="status" aria-live="polite">
          <LoadStatus
            loading="投稿を読み込み中…"
            result={rows || node.kind === "category" ? "" : undefined}
          />
        </div>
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
            <MessageItem
              key={row.id}
              guild={guild.id}
              channel={node.id}
              row={row}
              highlighted={row.id === highlight}
              fail={fail}
              removed={removed}
            />
          ))}
        </div>
      </section>
      <div className="conversation-footer" inert={showResults} aria-hidden={showResults}>
        <Simulation node={node} ready={!!rows} pending={pending} simulate={simulate} />
      </div>
    </main>
  );
}

function MessageItem({
  guild,
  channel,
  row,
  highlighted,
  fail,
  removed,
}: {
  guild: string;
  channel: string;
  row: Message;
  highlighted: boolean;
  fail: Props["fail"];
  removed: (id: string, result: Erasure | null) => void;
}) {
  const { action, open, key, dismiss } = useDialog<"history" | "erase" | "source">();
  const target =
    action === "source" ? row.referenceTarget : { guildId: guild, channelId: channel, id: row.id };
  return (
    <>
      <article
        data-highlighted={highlighted}
        data-message-id={row.id}
        data-deleted={!!row.deletedAt}
        className="enter"
      >
        <span className="avatar" aria-hidden="true">
          {row.author.slice(0, 1)}
        </span>
        <div className="post">
          <b>{row.author}</b>
          <time dateTime={row.createdAt}>{time.format(new Date(row.createdAt))}</time>
          {row.edited && <small>編集済み</small>}
          {row.deletedAt && <small className="removed">Discordで削除済み</small>}
          {row.referenceKind && (
            <button
              type="button"
              className="reference"
              disabled={!row.referenceTarget}
              onClick={() => open("source")}
            >
              {row.referenceKind === "reply" ? "返信元" : "転送元"}
              {row.referenceTarget ? "を表示" : "は参照できません"}
            </button>
          )}
          <p>{row.content}</p>
          <div className="post-actions">
            <button type="button" onClick={() => open("history")}>
              <History size={13} />
              履歴と添付
            </button>
            <button
              type="button"
              className="delete-icon"
              aria-label="投稿を削除"
              title="投稿を削除"
              onClick={() => open("erase")}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      </article>
      {action === "erase" && (
        <EraseMessage
          key={key}
          guild={guild}
          channel={channel}
          row={row}
          removed={(result) => removed(row.id, result)}
          fail={fail}
          dismiss={dismiss}
        />
      )}
      {(action === "history" || action === "source") && target && (
        <MessageHistory
          key={key}
          guild={target.guildId}
          channel={target.channelId}
          id={target.id}
          missing={() => {
            dismiss();
            removed(target.id, null);
          }}
          fail={fail}
          dismiss={dismiss}
        />
      )}
    </>
  );
}

// Short conversations are anchored to the bottom. Ease the change in height
// without retaining any previous message text or moving a scrolled history.
function useMessageList(latest: string | undefined, count: number | undefined) {
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef(0);
  const previousCount = useRef(0);
  useLayoutEffect(() => {
    const content = list.current;
    const viewport = content?.parentElement;
    if (!content || !viewport) return;
    const before = previous.current;
    const height = content.offsetHeight;
    previous.current = height;
    if (latest && count && count >= previousCount.current)
      viewport.scrollTop = viewport.scrollHeight;
    previousCount.current = count ?? 0;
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
  }, [latest, count]);
  return list;
}
