import type { Channel, Guild } from "@casru/api-client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TextField } from "../../components/TextField";
import { searchGateway } from "./gateway";
import { createSearchNavigation } from "./navigation";
import "./Search.css";

type Props = {
  guilds: Guild[];
  guild: Guild;
  node: Channel;
  select: (guild: Guild, node: Channel) => void;
  onUnauthorized: () => void;
  removedId?: { id: string; sequence: number } | undefined;
  openMessage: (guildId: string, channelId: string, id: string) => void;
};
export function Search({
  guilds,
  guild,
  node,
  select,
  onUnauthorized,
  openMessage,
  removedId,
}: Props) {
  const [nav] = useState(() =>
    createSearchNavigation({
      guilds,
      current: { guildId: guild.id, nodeId: node.id },
      gateway: { search: searchGateway },
      onUnauthorized,
    }),
  );
  const [view, setView] = useState(nav.snapshot);
  const list = useRef<HTMLDivElement>(null);
  const refresh = () => setView(nav.snapshot());
  useEffect(() => {
    nav.setCurrentLocation(guild.id, node.id);
  }, [nav, guild.id, node.id]);
  useEffect(() => () => nav.invalidateSession(), [nav]);
  useLayoutEffect(() => {
    if (removedId) {
      nav.removeMessage(removedId.id);
      setView(nav.snapshot());
    }
  }, [nav, removedId]);
  const run = async () => {
    const task = nav.submit();
    refresh();
    await task;
    refresh();
  };
  const back = () => {
    const position = nav.returnToResults();
    refresh();
    requestAnimationFrame(() => {
      if (list.current && position) {
        list.current.scrollTop = position.scrollTop;
        list.current
          .querySelector<HTMLButtonElement>(
            `[data-hit="${CSS.escape(position.focusedHitId ?? "")}"]`,
          )
          ?.focus({ preventScroll: true });
      }
    });
  };
  return (
    <div className="search-panel">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <TextField
          label="保存した投稿を検索"
          value={view.draft.query}
          onChange={(e) => {
            nav.updateDraft({ query: e.target.value });
            refresh();
          }}
        />
        <button type="submit">検索</button>
      </form>
      <TextField
        label="検索範囲を追加"
        role="combobox"
        aria-expanded={view.candidates.open}
        aria-controls="search-candidates"
        onChange={(e) => {
          nav.openCandidates(e.target.value);
          refresh();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            nav.moveCandidate(e.key === "ArrowDown" ? 1 : -1);
            refresh();
          } else if (e.key === "Enter" && view.candidates.open) {
            e.preventDefault();
            nav.selectCandidate();
            refresh();
          } else if (e.key === "Escape") {
            nav.closeCandidates();
            refresh();
          }
        }}
      />
      {view.candidates.open && (
        <div id="search-candidates" role="listbox">
          {view.candidates.items.map((item, i) => (
            <div
              key={item.key}
              role="option"
              tabIndex={-1}
              aria-selected={i === view.candidates.activeIndex}
            >
              <button
                type="button"
                onClick={() => {
                  while (nav.snapshot().candidates.activeIndex !== i) nav.moveCandidate(1);
                  nav.selectCandidate();
                  refresh();
                }}
              >
                {item.label} {item.kind === "place" && <small>{item.affiliation}</small>}
              </button>
            </div>
          ))}
        </div>
      )}
      {view.validationError && <p role="alert">{view.validationError}</p>}
      {view.canReturn && view.mode === "conversation" && (
        <button type="button" onClick={back}>
          検索結果へ戻る
        </button>
      )}
      {view.mode === "results" && (
        <section className="search-results scroll" ref={list} aria-label="検索結果">
          <button
            type="button"
            onClick={() => {
              nav.closeSearch();
              refresh();
            }}
          >
            検索を閉じる
          </button>
          {view.loading && <p role="status">検索中…</p>}
          {view.result.kind === "ok" && (
            <>
              {view.result.indexLag && <p>検索への反映を待っている投稿があります。</p>}
              {view.result.empty && <p>該当する投稿はありません。</p>}
              {view.result.hits.map((hit) => (
                <button
                  className="search-hit"
                  data-hit={hit.id}
                  key={hit.id}
                  type="button"
                  onClick={() => {
                    const target = nav.openHit(hit.id, list.current?.scrollTop ?? 0);
                    if (target) {
                      const g = guilds.find((g) => g.id === target.guildId);
                      const n = g?.nodes.find((n) => n.id === target.channelId);
                      if (g && n) {
                        openMessage(target.guildId, target.channelId, target.messageId);
                        select(g, n);
                      }
                    }
                    refresh();
                  }}
                >
                  <small>{hit.place?.breadcrumb}</small>
                  <strong>{hit.author}</strong>
                  <span>{hit.snippet}</span>
                  {hit.deletedAt && <small>Discordで削除済み</small>}
                </button>
              ))}
              {view.result.nextCursor && (
                <button
                  type="button"
                  disabled={view.loading}
                  onClick={() => {
                    const task = nav.loadMore();
                    refresh();
                    void task.then(refresh);
                  }}
                >
                  続きを読み込む
                </button>
              )}
            </>
          )}
          {view.result.kind !== "idle" && view.result.kind !== "ok" && (
            <p role="alert">{view.result.message}</p>
          )}
        </section>
      )}
    </div>
  );
}
