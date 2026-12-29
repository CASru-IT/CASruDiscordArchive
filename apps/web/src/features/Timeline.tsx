import type { Channel, Erasure, Guild, Message } from "@casru/api-client";
import { ExternalLink, History, Trash2 } from "lucide-react";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { CrossfadeText } from "../components/CrossfadeText";
import { useDialog } from "../components/Dialog";
import { LoadStatus } from "../components/LoadStatus";
import { PageEdge, PageRetry } from "../components/PageEdge";
import { Attachments } from "./Attachments";
import { ChannelIcon } from "./ChannelIcon";
import { Content, Extra } from "./Content";
import { EmojiMark } from "./EmojiMark";
import { EraseMessage } from "./EraseMessage";
import { MessageHistory } from "./MessageHistory";
import { Avatar, PostIdentity } from "./PostIdentity";
import { Simulation } from "./Simulation";
import { Search } from "./search/Search";
import { useConversation } from "./useConversation";

type ReadingPosition = { node: HTMLElement; offset: number; scrollTop?: number; end?: boolean };

type Props = {
  guilds: Guild[];
  select: (guild: Guild, node: Channel) => void;
  onUnauthorized: () => void;
  guild: Guild;
  node: Channel;
  fail: (error: unknown) => void;
};

export function Timeline({ guilds, select, onUnauthorized, guild, node, fail }: Props) {
  const [showResults, setShowResults] = useState(false);
  const [target, setTarget] = useState<{ guildId: string; channelId: string; id: string }>();
  const highlight =
    target?.guildId === guild.id && target.channelId === node.id ? target.id : undefined;
  const [removedId, setRemovedId] = useState<{ id: string; sequence: number }>();
  const removeSearchHit = useCallback((id: string) => {
    setTarget((current) => (current?.id === id ? undefined : current));
    setRemovedId((previous) => ({ id, sequence: (previous?.sequence ?? 0) + 1 }));
  }, []);
  const conversation = useRef<HTMLDivElement>(null);
  const reading = useRef<ReadingPosition | null>(null);
  const rememberPosition = useCallback(() => {
    const viewport = conversation.current;
    if (!viewport) return;
    const top = viewport.getBoundingClientRect().top;
    for (const node of viewport.querySelectorAll("article")) {
      if (node.getBoundingClientRect().bottom <= top) continue;
      const end = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 4;
      reading.current = { node, offset: node.offsetTop, scrollTop: viewport.scrollTop, end };
      return node.dataset.messageId;
    }
  }, []);
  const { rows, edges, extend, pending, simulate, remove, holdReads, retry } = useConversation(
    guild.id,
    node,
    fail,
    highlight,
    removeSearchHit,
    rememberPosition,
  );
  const list = useMessageList(rows, !highlight && !edges.after, reading);
  const pageEdge = (side: "before" | "after") => {
    const anchor = rows?.at(side === "before" ? 0 : -1)?.id;
    return anchor && edges[side] ? (
      <PageEdge
        key={`${edges.generation}/${side}/${anchor}`}
        viewport={conversation}
        active={!showResults}
        load={() => extend(side, anchor)}
      />
    ) : null;
  };
  const channelNames = new Map(guild.nodes.map((item) => [item.id, item.name]));
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (target && (target.guildId !== guild.id || target.channelId !== node.id)) {
      setTarget(undefined);
    }
  }, [target, guild.id, node.id]);
  const centered = useRef<typeof target>(undefined);
  useLayoutEffect(() => {
    if (!rows) {
      centered.current = undefined;
      return;
    }
    if (target !== centered.current && highlight && rows.some((row) => row.id === highlight)) {
      centered.current = target;
      conversation.current
        ?.querySelector(`[data-message-id="${CSS.escape(highlight)}"]`)
        ?.scrollIntoView({ block: "center" });
    }
  }, [highlight, rows, target]);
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
  const loading = !rows && !retry && node.kind !== "category";
  const summary =
    node.kind === "category"
      ? "カテゴリの保存設定は、配下のチャンネルに引き継がれます。"
      : node.decision === "disabled"
        ? "「新着を保存」をオンにすると、それ以降の投稿を記録します。"
        : "保存した投稿を古い順に表示しています。";
  return (
    <main className="timeline" data-search-results={showResults}>
      <header>
        <ChannelIcon kind={node.kind} size={19} />
        <h2 className="truncate">
          <CrossfadeText>{node.name}</CrossfadeText>
        </h2>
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
        data-loading-hit={!!highlight && !rows}
        data-loading-conversation={loading}
        aria-label="メッセージ一覧"
        tabIndex={-1}
      >
        <div className="conversation-status" role="status" aria-live="polite">
          <LoadStatus
            loading="投稿を読み込み中…"
            result={rows || retry || node.kind === "category" ? "" : undefined}
          />
        </div>
        {retry && (
          <div className="page-edge conversation-retry enter" role="alert">
            会話を読み込めませんでした
            <PageRetry viewport={conversation} retry={retry} />
          </div>
        )}
        <div ref={list} className="message-list" hidden={loading || (!!highlight && !rows)}>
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
          <div className="history-start">{pageEdge("before")}</div>
          {rows?.map((row) => (
            <MessageItem
              key={row.id}
              channels={channelNames}
              guild={guild.id}
              channel={node.id}
              row={row}
              highlighted={row.id === highlight}
              fail={fail}
              removed={removed}
              erasing={holdReads}
            />
          ))}
          {pageEdge("after")}
        </div>
      </section>
      <div className="conversation-footer" inert={showResults} aria-hidden={showResults}>
        <Simulation
          discord={!!guild.discord}
          node={node}
          ready={!!rows}
          pending={pending}
          simulate={simulate}
        />
      </div>
    </main>
  );
}

function MessageItem({
  channels,
  guild,
  channel,
  row,
  highlighted,
  fail,
  removed,
  erasing,
}: {
  channels: ReadonlyMap<string, string>;
  guild: string;
  channel: string;
  row: Message;
  highlighted: boolean;
  fail: Props["fail"];
  removed: (id: string, result: Erasure | null) => void;
  erasing: (active: boolean) => void;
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
        <Avatar author={row.author} avatar={row.avatar ?? null} />
        <div className="post">
          <PostIdentity post={row} />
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
          <p>
            <Content text={row.content} channels={channels} stamp={row} />
          </p>
          {row.extra && <Extra text={row.content} extra={row.extra} />}
          {row.attachments.length > 0 && (
            <Attachments
              guild={guild}
              channel={channel}
              post={row.id}
              files={row.attachments}
              images={row.vectorMark?.images ?? []}
            />
          )}
          {row.reactions.length > 0 && (
            <div className="reactions enter">
              {row.reactions.map(({ emoji, count, users }) => (
                <button
                  type="button"
                  className="enter"
                  key={emoji.id ?? emoji.name}
                  title={users.map((u) => u.name ?? u.id).join("、")}
                  aria-label={`${emoji.name} ${count}件の詳細`}
                  onClick={() => open("history")}
                >
                  <EmojiMark emoji={emoji} />
                  <CrossfadeText>{String(count)}</CrossfadeText>
                </button>
              ))}
            </div>
          )}
          <div className="post-actions">
            <a
              href={`https://discord.com/channels/${guild}/${channel}/${row.id}`}
              aria-label="Discordで開く"
              title={row.deletedAt ? "Discordで開く（元の投稿は削除済み）" : "Discordで開く"}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={15} />
            </a>
            <button
              type="button"
              aria-label="履歴と添付"
              title="履歴と添付"
              onClick={() => open("history")}
            >
              <History size={15} />
            </button>
            <button
              type="button"
              className="delete-icon"
              aria-label="投稿を削除"
              title="投稿を削除"
              onClick={() => open("erase")}
            >
              <Trash2 size={15} />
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
          erasing={erasing}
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
function useMessageList(
  rows: Message[] | undefined,
  latest: boolean,
  first: RefObject<ReadingPosition | null>,
) {
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef(0);
  const previousCount = useRef(0);
  useLayoutEffect(() => {
    const content = list.current;
    const viewport = content?.parentElement;
    if (!content || !viewport) return;
    const count = rows?.length;
    const before = previous.current;
    const height = content.offsetHeight;
    previous.current = rows ? height : 0;
    if (!rows) {
      for (const animation of content.getAnimations()) animation.cancel();
    }
    const anchor = first.current;
    const row = content.querySelector<HTMLElement>("article");
    first.current = row ? { node: row, offset: row.offsetTop } : null;
    // A reader at the end of the latest page follows new posts instead of holding the position.
    const follow = latest && !!anchor?.end;
    if (
      !follow &&
      anchor &&
      content.contains(anchor.node) &&
      (anchor.scrollTop !== undefined ||
        anchor.node !== row ||
        anchor.offset !== anchor.node.offsetTop)
    ) {
      // Compensate only for rows inserted above the reader, even if both ends load.
      viewport.scrollTop =
        (anchor.scrollTop ?? viewport.scrollTop) + anchor.node.offsetTop - anchor.offset;
    } else if (
      latest &&
      count &&
      count >= previousCount.current &&
      (follow ||
        !anchor ||
        !content.contains(anchor.node) ||
        viewport.scrollTop + viewport.clientHeight >= before)
    )
      viewport.scrollTop = viewport.scrollHeight;
    previousCount.current = count ?? 0;
    if (!rows || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!before) {
      content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      return;
    }
    if (Math.max(before, height) > viewport.clientHeight || before === height) return;
    const transform = getComputedStyle(content).transform;
    const remaining = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
    content.animate(
      [
        { transform: `translateY(${height - before + remaining}px)` },
        { transform: "translateY(0)" },
      ],
      { duration: 160, easing: "cubic-bezier(0.2, 0.7, 0.25, 1)" },
    );
  }, [latest, rows, first]);
  return list;
}
