import type { Channel, Guild } from "@casru/api-client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TextField } from "../../components/TextField";
import { searchGateway } from "./gateway";
import { createSearchNavigation } from "./navigation";
import "./Search.css";

type Props = {
  guilds: Guild[];
  authors: string[];
  guild: Guild;
  node: Channel;
  select: (guild: Guild, node: Channel) => void;
  onUnauthorized: () => void;
  onModeChange: (results: boolean) => void;
  removedId?: { id: string; sequence: number } | undefined;
  openMessage: (guildId: string, channelId: string, id: string) => void;
};
export function Search({
  guilds,
  authors,
  guild,
  node,
  select,
  onUnauthorized,
  onModeChange,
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
  const list = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const refresh = () => setView(nav.snapshot());
  useEffect(() => {
    nav.setCurrentLocation(guild.id, node.id);
    setView(nav.snapshot());
  }, [nav, guild.id, node.id]);
  useLayoutEffect(() => {
    onModeChange(view.mode === "results");
  }, [onModeChange, view.mode]);
  useEffect(() => {
    nav.setAuthors(authors);
  }, [nav, authors]);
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
        const focusTarget = list.current.querySelector<HTMLButtonElement>(
          `[data-hit="${CSS.escape(position.focusedHitId ?? "")}"]`,
        );
        (focusTarget ?? searchInput.current)?.focus({ preventScroll: true });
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
          ref={searchInput}
          label="投稿を検索"
          value={view.draft.query}
          role="combobox"
          aria-expanded={view.candidates.open}
          aria-controls="search-candidates"
          onChange={(e) => {
            nav.updateDraft({ query: e.target.value });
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
              const choice = view.candidates.items[view.candidates.activeIndex];
              nav.selectCandidate();
              if (choice?.kind === "place") nav.updateDraft({ query: "" });
              refresh();
            } else if (e.key === "Escape") {
              nav.closeCandidates();
              refresh();
            }
          }}
        />
        <button type="submit">検索</button>
      </form>
      {view.candidates.open && (
        <div id="search-candidates" role="listbox" aria-label="検索候補">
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
                  if (item.kind === "place") nav.updateDraft({ query: "" });
                  refresh();
                }}
              >
                {item.label} {item.kind === "place" && <small>{item.affiliation}</small>}
              </button>
            </div>
          ))}
        </div>
      )}
      <section className="search-scopes" aria-label="検索範囲">
        {(view.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }]).map((root) => {
          const g = guilds.find((item) => item.id === root.guildId);
          const n = g?.nodes.find((item) => item.id === root.nodeId);
          return (
            <button
              type="button"
              key={`${root.guildId}/${root.nodeId}`}
              onClick={() => {
                nav.updateDraft({
                  roots: (view.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }]).filter(
                    (item) => item.guildId !== root.guildId || item.nodeId !== root.nodeId,
                  ),
                });
                refresh();
              }}
              aria-label={`${g?.name ?? root.guildId} ${n?.name ?? "全体"}を範囲から外す`}
            >
              {g?.name} / {n?.name ?? "全体"} ×
            </button>
          );
        })}
      </section>
      <details className="search-options">
        <summary>検索条件</summary>
        <label>
          <input
            type="checkbox"
            checked={view.draft.includeThreads}
            onChange={(e) => {
              nav.updateDraft({ includeThreads: e.target.checked });
              refresh();
            }}
          />
          配下のスレッドを含む
        </label>
        <label>
          <input
            type="checkbox"
            checked={view.draft.history}
            onChange={(e) => {
              nav.updateDraft({ history: e.target.checked });
              refresh();
            }}
          />
          編集前の履歴を含む
        </label>
        <TextField
          label="投稿者"
          value={view.draft.author ?? ""}
          onChange={(e) => {
            nav.updateDraft({ author: e.target.value });
            refresh();
          }}
        />
        <TextField
          label="投稿ID"
          value={view.draft.messageId ?? ""}
          onChange={(e) => {
            nav.updateDraft({ messageId: e.target.value });
            refresh();
          }}
        />
        <TextField
          label="開始日時"
          type="datetime-local"
          value={view.draft.from?.slice(0, 16) ?? ""}
          onChange={(e) => {
            nav.updateDraft({
              from: e.target.value ? new Date(e.target.value).toISOString() : undefined,
            });
            refresh();
          }}
        />
        <TextField
          label="終了日時"
          type="datetime-local"
          value={view.draft.to?.slice(0, 16) ?? ""}
          onChange={(e) => {
            nav.updateDraft({
              to: e.target.value ? new Date(e.target.value).toISOString() : undefined,
            });
            refresh();
          }}
        />
      </details>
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
