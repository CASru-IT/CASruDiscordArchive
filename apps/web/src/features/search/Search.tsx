import type { Channel, Guild } from "@casru/api-client";
import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  Hash,
  ListFilter,
  Search as Magnifier,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ApiError } from "../../client";
import { CrossfadeText } from "../../components/CrossfadeText";
import { TextField } from "../../components/TextField";
import { Avatar, PostIdentity } from "../PostIdentity";
import { searchAuthors, searchGateway } from "./gateway";
import { createSearchNavigation } from "./navigation";
import { parseSearchInput, searchIncludesThreads } from "./query";
import type { SearchDraft } from "./types";
import "./Search.css";

function Snippet({ text, term }: { text: string; term: string }) {
  const index = term ? text.indexOf(term) : -1;
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark>{term}</mark>
      {text.slice(index + term.length)}
    </>
  );
}

type ScopeRoot = NonNullable<SearchDraft["roots"]>[number];
type ReturningScope = {
  width: number;
  margin: string;
  left: string;
  right: string;
  opacity: string;
  transform: string;
};
type LeavingScope = {
  root: ScopeRoot;
  position: number;
  width: number;
  fullWidth: number;
  left: string;
  right: string;
  start: ReturningScope;
  returning?: ReturningScope;
};
const sameScope = (a: ScopeRoot, b: ScopeRoot) => a.guildId === b.guildId && a.nodeId === b.nodeId;
function discardLeaving(items: LeavingScope[], discard: (item: LeavingScope) => boolean) {
  const removed = items.filter(discard);
  if (!removed.length) return items;
  return items
    .filter((item) => !discard(item))
    .map((item) => ({
      ...item,
      position:
        item.position -
        removed.filter((old) => !old.returning && old.position < item.position).length,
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
  const leavingScopesRef = useRef<LeavingScope[]>([]);
  const changeLeavingScopes = useCallback((change: (items: LeavingScope[]) => LeavingScope[]) => {
    const next = change(leavingScopesRef.current);
    leavingScopesRef.current = next;
    setLeavingScopes(next);
  }, []);
  const [candidateError, setCandidateError] = useState("");
  const list = useRef<HTMLElement>(null);
  const scopeList = useRef<HTMLElement>(null);
  const lastLocation = useRef({ guildId: guild.id, nodeId: node.id });
  const searchInput = useRef<HTMLInputElement>(null);
  const pendingRestore = useRef<{ scrollTop: number; focusedHitId: string | null } | null>(null);
  useEffect(() => {
    const cancelRestore = (event: Event) => {
      if (event.isTrusted) pendingRestore.current = null;
    };
    const events = ["keydown", "pointerdown", "wheel", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, cancelRestore, true);
    return () => {
      for (const event of events) window.removeEventListener(event, cancelRestore, true);
    };
  }, []);
  const refresh = () => {
    let next = nav.snapshot();
    let roots = next.draft.roots ?? [lastLocation.current];
    const currentLeaving = leavingScopesRef.current;
    const revived = currentLeaving.filter(
      (item) => !item.returning && roots.some((r) => sameScope(r, item.root)),
    );
    if (revived.length && next.draft.roots) {
      const ordered = roots.filter((root) => !revived.some((item) => sameScope(root, item.root)));
      for (const item of [...revived].sort((a, b) => a.position - b.position)) {
        const before = currentLeaving.filter(
          (other) =>
            !roots.some((root) => sameScope(root, other.root)) && other.position < item.position,
        ).length;
        ordered.splice(Math.max(0, item.position - before), 0, item.root);
      }
      nav.updateDraft({ roots: ordered });
      next = nav.snapshot();
      roots = ordered;
      const elements = Array.from(
        scopeList.current?.querySelectorAll<HTMLElement>(".search-scope-chip") ?? [],
      );
      const measurements = revived.map((item) => {
        const element = elements.find(
          (el) => el.dataset.scopeKey === JSON.stringify([item.root.guildId, item.root.nodeId]),
        );
        const style = element && getComputedStyle(element);
        return {
          root: item.root,
          visual: {
            width: element?.getBoundingClientRect().width ?? 0,
            margin: style?.marginRight ?? "0px",
            left: style?.paddingLeft ?? "0px",
            right: style?.paddingRight ?? "0px",
            opacity: style?.opacity ?? "0",
            transform: style?.transform ?? "none",
          },
        };
      });
      changeLeavingScopes((items) =>
        items.map((item) => {
          const visual = measurements.find((m) => sameScope(m.root, item.root))?.visual;
          return visual ? { ...item, returning: visual } : item;
        }),
      );
    }
    setView(next);
  };
  useEffect(() => {
    nav.setGuilds(guilds);
    const current = nav.snapshot();
    if (current.candidates.open) nav.openCandidates(current.draft.query);
    setView(nav.snapshot());
  }, [guilds, nav]);
  useEffect(() => {
    if (lastLocation.current.guildId !== guild.id || lastLocation.current.nodeId !== node.id) {
      changeLeavingScopes(() => []);
      lastLocation.current = { guildId: guild.id, nodeId: node.id };
    }
    nav.setCurrentLocation(guild.id, node.id);
    setView(nav.snapshot());
  }, [changeLeavingScopes, nav, guild.id, node.id]);
  useLayoutEffect(() => {
    onModeChange(view.mode === "results");
  }, [onModeChange, view.mode]);
  const scopeKey = JSON.stringify({
    revision: removedId?.sequence,
    selection: view.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }],
    includeThreads: view.draft.includeThreads && searchIncludesThreads(view.draft.query),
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
    pendingRestore.current = null;
    const task = nav.submit();
    if (!nav.snapshot().validationError) clearHighlight();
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
    changeLeavingScopes(() => []);
    setView(nav.snapshot());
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
  const scopes: { root: ScopeRoot; leaving: boolean; slot?: LeavingScope }[] = activeRoots
    .filter((root) => !leavingScopes.some((item) => sameScope(root, item.root)))
    .map((root) => ({ root, leaving: false }));
  for (const item of [...leavingScopes].sort((a, b) => a.position - b.position)) {
    scopes.splice(item.position, 0, { root: item.root, leaving: !item.returning, slot: item });
  }
  const submitted = view.exportScope?.draft.query;
  const parsed = submitted && parseSearchInput(submitted);
  const term =
    parsed && parsed.ok && parsed.condition.type === "text" ? parsed.condition.value : "";
  const count =
    view.result.kind === "ok"
      ? `${view.result.hits.length}件${view.result.nextCursor || view.result.indexLag ? "を表示" : ""}`
      : "";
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
          placeholder="投稿を検索"
          autoComplete="off"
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
          onFocus={() => {
            pendingRestore.current = null;
          }}
          onPointerDown={() => {
            pendingRestore.current = null;
          }}
          onChange={(e) => {
            pendingRestore.current = null;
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
        <button type="submit" aria-label="検索" title="検索">
          <Magnifier size={16} />
        </button>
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
                {item.kind === "filter" ? (
                  <ListFilter size={15} />
                ) : item.kind === "author" ? (
                  <AtSign size={15} />
                ) : (
                  <Hash size={15} />
                )}
                <span>{item.label}</span>{" "}
                <small>{item.kind === "filter" ? item.description : item.affiliation}</small>
              </button>
            </div>
          ))}
          <p role="status">
            <CrossfadeText>{candidateError}</CrossfadeText>
          </p>
        </div>
      </form>
      <div className="search-tools">
        <span className="scope-caption">検索範囲</span>
        <section ref={scopeList} className="search-scopes" aria-label="検索範囲">
          {scopes.map(({ root, leaving, slot }, position) => {
            const g = guilds.find((item) => item.id === root.guildId);
            const n = g?.nodes.find((item) => item.id === root.nodeId);
            return (
              <button
                type="button"
                key={`${root.guildId}/${root.nodeId}`}
                className="search-scope-chip"
                data-leaving={leaving}
                data-returning={!!slot?.returning}
                data-scope-key={JSON.stringify([root.guildId, root.nodeId])}
                style={
                  slot
                    ? ({
                        "--scope-width": `${slot.width}px`,
                        "--scope-full-width": `${slot.fullWidth}px`,
                        "--scope-left": slot.left,
                        "--scope-right": slot.right,
                        "--scope-from-width": `${(slot.returning ?? slot.start).width}px`,
                        "--scope-from-margin": (slot.returning ?? slot.start).margin,
                        "--scope-from-left": (slot.returning ?? slot.start).left,
                        "--scope-from-right": (slot.returning ?? slot.start).right,
                        "--scope-from-opacity": (slot.returning ?? slot.start).opacity,
                        "--scope-from-transform": (slot.returning ?? slot.start).transform,
                      } as CSSProperties)
                    : undefined
                }
                inert={leaving}
                aria-hidden={leaving}
                onAnimationEnd={(event) => {
                  if (slot && event.target === event.currentTarget)
                    changeLeavingScopes((items) =>
                      discardLeaving(items, (item) => sameScope(item.root, root)),
                    );
                }}
                onClick={(event) => {
                  const width = event.currentTarget.getBoundingClientRect().width;
                  const style = getComputedStyle(event.currentTarget);
                  const start = {
                    width,
                    margin: style.marginRight,
                    left: style.paddingLeft,
                    right: style.paddingRight,
                    opacity: style.opacity,
                    transform: style.transform,
                  };
                  changeLeavingScopes((items) => [
                    ...discardLeaving(items, (item) => sameScope(item.root, root)),
                    {
                      root,
                      position,
                      width,
                      fullWidth: slot?.fullWidth ?? width,
                      left: slot?.left ?? style.paddingLeft,
                      right: slot?.right ?? style.paddingRight,
                      start,
                    },
                  ]);
                  nav.updateDraft({
                    roots: (
                      nav.snapshot().draft.roots ?? [{ guildId: guild.id, nodeId: node.id }]
                    ).filter(
                      (item) => item.guildId !== root.guildId || item.nodeId !== root.nodeId,
                    ),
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
              <ArrowLeft size={15} />
              検索結果へ戻る
            </button>
          </div>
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
        <div className="results-title">
          <h3>
            検索結果 <CrossfadeText>{count}</CrossfadeText>
          </h3>
          <button
            type="button"
            aria-label="検索を閉じる"
            title="検索を閉じる"
            onClick={() => {
              nav.closeSearch();
              clearHighlight();
              changeLeavingScopes(() => []);
              setView(nav.snapshot());
            }}
          >
            <X size={16} />
          </button>
        </div>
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
                <Avatar author={hit.author} />
                <span className="hit-content">
                  <PostIdentity post={hit} />
                  <span className="hit-snippet">
                    <Snippet text={hit.snippet} term={term} />
                  </span>
                  <small className="hit-path">
                    <Hash size={12} />
                    {hit.place?.breadcrumb}
                  </small>
                </span>
                <ArrowRight size={15} className="hit-open" />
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
