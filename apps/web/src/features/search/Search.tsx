import type { Channel, Guild } from "@casru/api-client";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../../client";
import { CrossfadeText } from "../../components/CrossfadeText";
import { TextField } from "../../components/TextField";
import { searchAuthors, searchGateway } from "./gateway";
import { createSearchNavigation } from "./navigation";
import type { SearchDraft } from "./types";
import "./Search.css";

type ScopeRoot = NonNullable<SearchDraft["roots"]>[number];
type LeavingScope = { root: ScopeRoot; position: number; width: number };
const sameScope = (a: ScopeRoot, b: ScopeRoot) => a.guildId === b.guildId && a.nodeId === b.nodeId;
function discardLeaving(items: LeavingScope[], discard: (item: LeavingScope) => boolean) {
  const removed = items.filter(discard);
  if (!removed.length) return items;
  return items
    .filter((item) => !discard(item))
    .map((item) => ({
      ...item,
      position: item.position - removed.filter((old) => old.position < item.position).length,
    }));
}

type Props = {
  guilds: Guild[];
  guild: Guild;
  node: Channel;
  select: (guild: Guild, node: Channel) => void;
  onUnauthorized: () => void;
  onModeChange: (results: boolean) => void;
  clearHighlight: () => void;
  removedId?: { id: string; sequence: number } | undefined;
  openMessage: (guildId: string, channelId: string, id: string) => void;
};
export function Search({
  guilds,
  guild,
  node,
  select,
  onUnauthorized,
  onModeChange,
  clearHighlight,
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
  const [leavingScopes, setLeavingScopes] = useState<LeavingScope[]>([]);
  const [candidateError, setCandidateError] = useState("");
  const list = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pendingRestore = useRef<{ scrollTop: number; focusedHitId: string | null } | null>(null);
  const refresh = () => {
    const next = nav.snapshot();
    const roots = next.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }];
    setLeavingScopes((items) =>
      discardLeaving(items, (item) => roots.some((r) => sameScope(r, item.root))),
    );
    setView(next);
  };
  useEffect(() => {
    nav.setGuilds(guilds);
    const current = nav.snapshot();
    if (current.candidates.open) nav.openCandidates(current.draft.query);
    setView(nav.snapshot());
  }, [guilds, nav]);
  useEffect(() => {
    nav.setCurrentLocation(guild.id, node.id);
    setView(nav.snapshot());
  }, [nav, guild.id, node.id]);
  useLayoutEffect(() => {
    onModeChange(view.mode === "results");
  }, [onModeChange, view.mode]);
  const scopeKey = JSON.stringify({
    revision: removedId?.sequence,
    selection: view.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }],
    includeThreads:
      view.draft.includeThreads && !/(?:^|\s)threads:false(?:\s|$)/i.test(view.draft.query),
  });
  useLayoutEffect(() => {
    const input = view.draft.query;
    const match = /(?:^|[\s(])from:([^\s()]*)$/i.exec(input);
    if (!view.candidates.open || !match) {
      setCandidateError("");
      return;
    }
    const controller = new AbortController();
    nav.setAuthors([]);
    nav.openCandidates(input);
    setView(nav.snapshot());
    setCandidateError("");
    const scope = JSON.parse(scopeKey) as {
      selection: NonNullable<typeof view.draft.roots>;
      includeThreads: boolean;
    };
    const timer = window.setTimeout(() => {
      void searchAuthors(scope.selection, scope.includeThreads, match[1] ?? "", controller.signal)
        .then((authors) => {
          if (controller.signal.aborted) return;
          const current = nav.snapshot();
          if (!current.candidates.open || current.draft.query !== input) return;
          nav.setAuthors(authors);
          nav.openCandidates(input);
          setView(nav.snapshot());
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
            nav.invalidateSession();
            onUnauthorized();
            return;
          }
          setCandidateError("投稿者候補を取得できません。入力して検索できます。");
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [nav, onUnauthorized, scopeKey, view.candidates.open, view.draft.query]);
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
  const restore = () => {
    const position = pendingRestore.current;
    if (!list.current || !position) return;
    list.current.scrollTop = position.scrollTop;
    const target = list.current.querySelector<HTMLButtonElement>(
      `[data-hit="${CSS.escape(position.focusedHitId ?? "")}"]`,
    );
    (target ?? searchInput.current)?.focus({ preventScroll: true });
  };
  const back = () => {
    pendingRestore.current = nav.returnToResults();
    refresh();
    requestAnimationFrame(() => {
      restore();
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        pendingRestore.current = null;
    });
  };
  const searchStatus = view.loading
    ? "検索中…"
    : view.result.kind === "ok"
      ? view.result.indexLag
        ? "検索への反映を待っている投稿があります。"
        : view.result.empty
          ? "該当する投稿はありません。"
          : view.result.hits.length === 0 && view.result.nextCursor
            ? "続きを読み込んでください。"
            : ""
      : view.result.kind === "idle"
        ? ""
        : view.result.message;
  const searchError = view.result.kind !== "ok" && view.result.kind !== "idle";
  const activeRoots = view.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }];
  const scopes: { root: (typeof activeRoots)[number]; leaving: boolean; width?: number }[] =
    activeRoots.map((root) => ({ root, leaving: false }));
  for (const item of [...leavingScopes].sort((a, b) => a.position - b.position)) {
    if (!activeRoots.some((r) => r.guildId === item.root.guildId && r.nodeId === item.root.nodeId))
      scopes.splice(item.position, 0, { root: item.root, leaving: true, width: item.width });
  }
  const canReturn = view.canReturn && view.mode === "conversation";
  return (
    <div className="search-panel">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          nav.closeCandidates();
          void run();
        }}
      >
        <TextField
          ref={searchInput}
          label="投稿を検索"
          reserveHint
          error={view.validationError ?? ""}
          value={view.draft.query}
          role="combobox"
          aria-expanded={view.candidates.open}
          aria-controls="search-candidates"
          aria-activedescendant={
            view.candidates.open && view.candidates.items.length
              ? `search-candidate-${view.candidates.activeIndex}`
              : undefined
          }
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
            } else if (
              e.key === "Enter" &&
              view.candidates.open &&
              view.candidates.items.length > 0
            ) {
              e.preventDefault();
              nav.selectCandidate();
              refresh();
            } else if (e.key === "Escape") {
              nav.closeCandidates();
              refresh();
            }
          }}
        />
        <button type="submit">検索</button>
      </form>
      <div
        id="search-candidates"
        role="listbox"
        aria-label="検索候補"
        className="search-candidates"
        data-open={view.candidates.open}
        inert={!view.candidates.open}
        aria-hidden={!view.candidates.open}
      >
        {view.candidates.items.map((item, i) => (
          <div
            key={item.key}
            id={`search-candidate-${i}`}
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
              {item.kind === "filter" && <small>{item.description}</small>}
              {item.kind === "author" && <small>{item.affiliation}</small>}
            </button>
          </div>
        ))}
        <p role="status">
          <CrossfadeText>{candidateError}</CrossfadeText>
        </p>
      </div>
      <section className="search-scopes" aria-label="検索範囲">
        {scopes.map(({ root, leaving, width }, position) => {
          const g = guilds.find((item) => item.id === root.guildId);
          const n = g?.nodes.find((item) => item.id === root.nodeId);
          return (
            <button
              type="button"
              key={`${root.guildId}/${root.nodeId}`}
              className="search-scope-chip"
              data-leaving={leaving}
              style={leaving ? ({ "--scope-width": `${width}px` } as CSSProperties) : undefined}
              inert={leaving}
              aria-hidden={leaving}
              onAnimationEnd={(event) => {
                if (leaving && event.target === event.currentTarget)
                  setLeavingScopes((items) =>
                    discardLeaving(items, (item) => sameScope(item.root, root)),
                  );
              }}
              onClick={(event) => {
                const width = event.currentTarget.getBoundingClientRect().width;
                setLeavingScopes((items) => [
                  ...discardLeaving(items, (item) => sameScope(item.root, root)),
                  { root, position, width },
                ]);
                nav.updateDraft({
                  roots: (
                    nav.snapshot().draft.roots ?? [{ guildId: guild.id, nodeId: node.id }]
                  ).filter((item) => item.guildId !== root.guildId || item.nodeId !== root.nodeId),
                });
                refresh();
                searchInput.current?.focus({ preventScroll: true });
              }}
              aria-label={`${g?.name ?? root.guildId} ${n?.name ?? "全体"}を範囲から外す`}
            >
              {g?.name} / {n?.name ?? "全体"} ×
            </button>
          );
        })}
      </section>
      <div
        className="search-return"
        data-visible={canReturn}
        inert={!canReturn}
        aria-hidden={!canReturn}
      >
        <div>
          <button type="button" onClick={back}>
            検索結果へ戻る
          </button>
        </div>
      </div>
      <section
        className="search-results scroll"
        ref={list}
        aria-label="検索結果"
        data-open={view.mode === "results"}
        inert={view.mode !== "results"}
        aria-hidden={view.mode !== "results"}
        onTransitionEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.propertyName === "max-height" &&
            view.mode === "results" &&
            pendingRestore.current
          ) {
            restore();
            pendingRestore.current = null;
          }
        }}
      >
        <button
          type="button"
          onClick={() => {
            nav.closeSearch();
            clearHighlight();
            refresh();
          }}
        >
          検索を閉じる
        </button>
        <p className="search-status" role={searchError ? "alert" : "status"} aria-atomic="true">
          <CrossfadeText>{searchStatus}</CrossfadeText>
        </p>
        {view.result.kind === "ok" && (
          <>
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
                {hit.edited && <small>編集済み</small>}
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
      </section>
    </div>
  );
}
