import type { Channel, Guild } from "@casru/api-client";
import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  ChevronDown,
  Hash,
  ListFilter,
  Search as Magnifier,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "../../client";
import { CrossfadeText } from "../../components/CrossfadeText";
import { PageEdge } from "../../components/PageEdge";
import { SmoothHeight } from "../../components/SmoothHeight";
import { switchView } from "../../components/switchView";
import { TextField } from "../../components/TextField";
import { useExport } from "../export/ExportContext";
import { Avatar, PostIdentity } from "../PostIdentity";
import { buildSearchCriteria, searchAuthors, searchGateway } from "./gateway";
import { createSearchNavigation, describePlace } from "./navigation";
import {
  methodControls,
  methodOf,
  parseSearchInput,
  searchIncludesThreads,
  setMethod,
  setOption,
} from "./query";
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
  const { exporter, setExportMode } = useExport();
  const [nav] = useState(() =>
    createSearchNavigation({
      guilds,
      current: { guildId: guild.id, nodeId: node.id },
      gateway: { search: searchGateway },
      onUnauthorized,
    }),
  );
  const [view, setView] = useState(nav.snapshot);
  const [showScopes, setShowScopes] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showScopes) return;
    const outside = (e: Event) => {
      if (e.target instanceof Node && !menu.current?.contains(e.target)) setShowScopes(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [showScopes]);
  const [candidateError, setCandidateError] = useState("");
  const list = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const memberFocus = useRef<string | undefined>(undefined);
  const pendingRestore = useRef<{ scrollTop: number; focusedHitId: string | null } | null>(null);
  const refresh = () => setView(nav.snapshot());
  useEffect(() => {
    nav.setGuilds(guilds);
    const current = nav.snapshot();
    if (current.candidates.open) nav.openCandidates(current.draft.query);
    setView(nav.snapshot());
  }, [guilds, nav]);
  useEffect(() => {
    setShowScopes(false);
    nav.setCurrentLocation(guild.id, node.id);
    setView(nav.snapshot());
  }, [nav, guild.id, node.id]);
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
    exporter.clearSearch();
    const task = nav.submit();
    refresh();
    await task;
    refresh();
  };
  useLayoutEffect(() => {
    const position = pendingRestore.current;
    if (view.mode !== "results" || !list.current || !position) return;
    pendingRestore.current = null;
    list.current.scrollTop = position.scrollTop;
    const target = list.current.querySelector<HTMLButtonElement>(
      `[data-hit="${CSS.escape(position.focusedHitId ?? "")}"]`,
    );
    const member = memberFocus.current
      ? target
          ?.closest("article")
          ?.querySelector<HTMLButtonElement>(`[data-message="${CSS.escape(memberFocus.current)}"]`)
      : null;
    (member ?? target ?? searchInput.current)?.focus({ preventScroll: true });
  }, [view.mode]);
  const back = () =>
    switchView("search", () => {
      pendingRestore.current = nav.returnToResults();
      setShowScopes(false);
      setView(nav.snapshot());
    });
  const searchStatus =
    view.loading && view.result.kind !== "ok"
      ? "検索中…"
      : view.result.kind === "ok"
        ? view.result.indexLag
          ? "検索への反映を待っている投稿があります。"
          : view.result.empty
            ? "該当する投稿はありません。"
            : ""
        : view.result.kind === "idle"
          ? ""
          : view.result.message;
  const searchError = view.result.kind !== "ok" && view.result.kind !== "idle";
  const activeRoots = view.draft.roots ?? [{ guildId: guild.id, nodeId: node.id }];
  const clearSearch = () => {
    // Close immediately, even if the user confirms a ZIP or starts another query this frame.
    exporter.clearSearch();
    nav.closeSearch();
    clearHighlight();
    setShowScopes(false);
    searchInput.current?.focus({ preventScroll: true });
    if (view.mode === "results") switchView("search", refresh);
    else refresh();
  };
  const showingCandidates =
    view.candidates.open && (view.candidates.items.length > 0 || !!candidateError);
  const canClear = !!view.draft.query || !!view.draft.roots || view.canReturn;
  const submitted = view.exportScope?.draft.query;
  const parsed = submitted && parseSearchInput(submitted);
  const term =
    parsed && parsed.ok && parsed.condition?.type === "text" ? parsed.condition.value : "";
  const count =
    view.result.kind === "ok"
      ? `${view.result.hits.length}件${view.result.nextCursor || view.result.indexLag ? "を表示" : ""}`
      : "";
  const input = view.draft.query;
  const method = methodOf(input);
  const controls = methodControls(input);
  const change = (query: string) => {
    nav.updateDraft({ query });
    nav.closeCandidates();
    refresh();
  };
  const visit = (hit: { id: string; guildId: string }, memberId?: string) =>
    switchView(hit.guildId === guild.id ? "channel" : "server", () => {
      memberFocus.current = memberId;
      const target = nav.openHit(hit.id, list.current?.scrollTop ?? 0, memberId);
      if (target) {
        const g = guilds.find((g) => g.id === target.guildId);
        const n = g?.nodes.find((n) => n.id === target.channelId);
        if (g && n) {
          openMessage(target.guildId, target.channelId, target.messageId);
          select(g, n);
        }
      }
      refresh();
    });
  const completeCandidate = () => {
    nav.selectCandidate();
    const next = nav.snapshot().draft.query;
    refresh();
    const field = searchInput.current;
    field?.focus({ preventScroll: true });
    if (/(?:semantic|image):""$/.test(next))
      requestAnimationFrame(() => {
        if (field?.value === next) field.setSelectionRange(next.length - 1, next.length - 1);
      });
  };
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
          aria-expanded={showingCandidates}
          aria-controls="search-candidates"
          aria-activedescendant={
            view.candidates.open && view.candidates.items.length
              ? `search-candidate-${view.candidates.activeIndex}`
              : undefined
          }
          onClick={() => {
            if (!input) {
              nav.openCandidates("");
              refresh();
            }
          }}
          onChange={(e) => {
            nav.updateDraft({ query: e.target.value });
            nav.openCandidates(e.target.value);
            refresh();
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" && !showingCandidates && !input) {
              e.preventDefault();
              nav.openCandidates("");
              refresh();
              return;
            }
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
              completeCandidate();
            } else if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (showingCandidates) {
                nav.closeCandidates();
                refresh();
              } else clearSearch();
            }
          }}
        />
        <button
          type="button"
          className="clear-search"
          aria-label="検索を解除"
          title="検索を解除（Esc）"
          inert={!canClear}
          aria-hidden={!canClear}
          onClick={clearSearch}
        >
          <X size={14} />
        </button>
        <button type="submit" aria-label="検索" title="検索">
          <Magnifier size={16} />
        </button>
        <div
          id="search-candidates"
          role="listbox"
          aria-label="検索候補"
          className="search-candidates"
          data-open={showingCandidates}
          inert={!showingCandidates}
          aria-hidden={!showingCandidates}
        >
          <SmoothHeight>
            {view.candidates.items.map((item, i) => (
              <div
                key={item.key}
                id={`search-candidate-${i}`}
                className="enter"
                role="option"
                tabIndex={-1}
                aria-selected={i === view.candidates.activeIndex}
              >
                <button
                  type="button"
                  onClick={() => {
                    while (nav.snapshot().candidates.activeIndex !== i) nav.moveCandidate(1);
                    completeCandidate();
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
          </SmoothHeight>
        </div>
      </form>
      <div className="search-tools">
        <div className="scope-menu" ref={menu}>
          <button
            className="scope-trigger"
            type="button"
            aria-label={`検索範囲を確認 ${activeRoots.length}件`}
            title="検索方法と範囲"
            aria-description="通常検索・意味検索・画像検索の切り替え、件数と表示順"
            aria-controls="search-scopes"
            aria-expanded={showScopes}
            onKeyDown={(event) => {
              if (event.key === "Escape") setShowScopes(false);
            }}
            onClick={() => {
              nav.closeCandidates();
              refresh();
              setShowScopes(!showScopes);
            }}
          >
            <CrossfadeText>
              {method === "plain" ? "通常" : method === "image" ? "画像" : "意味"}
            </CrossfadeText>{" "}
            <CrossfadeText>{`${activeRoots.length}件`}</CrossfadeText>
            <ChevronDown size={13} />
          </button>
          <section
            id="search-scopes"
            className="search-scopes"
            aria-label="検索設定"
            onKeyDown={(event) => {
              if (event.key === "Escape") searchInput.current?.focus();
            }}
            inert={!showScopes}
            aria-hidden={!showScopes}
          >
            <SmoothHeight>
              <strong>検索方法</strong>
              <div className="method-row">
                {(["plain", "semantic", "image"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={method === kind}
                    onClick={() => {
                      const next = setMethod(input, kind);
                      change(next);
                      if (kind === "plain" || next.includes(':""')) {
                        const field = searchInput.current;
                        field?.focus({ preventScroll: true });
                        const start = next.indexOf(':""') + 2;
                        if (start > 1)
                          requestAnimationFrame(() => {
                            if (field?.value === next) field.setSelectionRange(start, start);
                          });
                      }
                    }}
                  >
                    {kind === "plain" ? "通常検索" : kind === "semantic" ? "意味検索" : "画像検索"}
                  </button>
                ))}
              </div>
              <div
                className="method-collapse"
                inert={method === "plain"}
                aria-hidden={method === "plain"}
              >
                <div className="method-options">
                  <label>
                    上位{" "}
                    <input
                      aria-label="検索件数"
                      type="number"
                      min="1"
                      max="100"
                      value={controls.limit}
                      onChange={(e) => change(setOption(input, "limit", e.target.value))}
                    />{" "}
                    件
                  </label>
                  <select
                    aria-label="表示順"
                    value={controls.order}
                    onChange={(e) => change(setOption(input, "sort", e.target.value))}
                  >
                    <option value="relevance">関連度順</option>
                    <option value="newest">新しい順</option>
                    <option value="oldest">古い順</option>
                  </select>
                  <small>最新版のみ</small>
                </div>
              </div>
              <section aria-label="検索範囲">
                <strong>検索範囲</strong>
                {activeRoots.length === 0 && (
                  <p>検索欄にチャンネル名を入力して候補から選択してください。</p>
                )}
                {activeRoots.map((root) => {
                  const g = guilds.find((item) => item.id === root.guildId);
                  const nodeName = g?.nodes.find((item) => item.id === root.nodeId)?.name;
                  const label =
                    (root.nodeId && describePlace(guilds, root.guildId, root.nodeId)?.breadcrumb) ??
                    `${g?.name ?? root.guildId} / ${nodeName ?? root.nodeId ?? "全体"}`;
                  return (
                    <button
                      key={`${root.guildId}/${root.nodeId}`}
                      type="button"
                      aria-label={`${label}を範囲から外す`}
                      title="範囲から外す"
                      onKeyDown={(event) => {
                        if (event.key === "Escape") searchInput.current?.focus();
                      }}
                      onClick={() => {
                        nav.updateDraft({ roots: activeRoots.filter((item) => item !== root) });
                        refresh();
                        setShowScopes(false);
                        searchInput.current?.focus({ preventScroll: true });
                      }}
                    >
                      <span>{label}</span>
                      <X size={15} />
                    </button>
                  );
                })}
              </section>
            </SmoothHeight>
          </section>
        </div>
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
        tabIndex={-1}
        aria-label="検索結果"
        data-open={view.mode === "results"}
        inert={view.mode !== "results"}
        aria-hidden={view.mode !== "results"}
      >
        <div className="results-title">
          <h3>
            検索結果 <CrossfadeText>{count}</CrossfadeText>
          </h3>
          {view.result.kind === "ok" && !view.loading && view.exportScope && (
            <button
              type="button"
              className="export-results"
              disabled={exporter.snapshot().pending}
              onClick={() => {
                const scope = view.exportScope;
                if (!scope || view.result.kind !== "ok") return;
                const criteria = buildSearchCriteria({
                  draft: scope.draft,
                  places: scope.places,
                  cursor: null,
                });
                const indexPending = view.result.indexLag;
                exporter.chooseSearch({
                  ...criteria,
                  places: scope.places,
                  indexPending,
                });
                setExportMode(true);
              }}
            >
              検索結果を書き出す
            </button>
          )}
          <button
            type="button"
            aria-label="検索を閉じる"
            title="検索を閉じる"
            onClick={clearSearch}
          >
            <X size={16} />
          </button>
        </div>
        <p
          className="search-status"
          data-visible={!!searchStatus}
          role={searchError ? "alert" : "status"}
          aria-atomic="true"
        >
          <CrossfadeText>{searchStatus}</CrossfadeText>
        </p>
        {view.result.kind === "ok" && (
          <>
            {view.result.hits.map((hit, index) =>
              hit.group ? (
                <article className="vector-hit enter" key={hit.id} data-result={hit.id}>
                  <header>
                    <span>
                      {index + 1} · {hit.group.attachmentId ? "画像" : "会話"}
                    </span>
                    {hit.place?.breadcrumb}
                  </header>
                  {hit.group.members.map((member, i) => {
                    const group = hit.group!;
                    const file = member.files?.find((f) => f.id === group.attachmentId);
                    const matched = group.matchedIds.includes(member.id);
                    return (
                      <button
                        type="button"
                        className="search-hit"
                        key={member.id}
                        data-hit={i === 0 ? hit.id : undefined}
                        data-message={member.id}
                        onClick={() => visit(hit, member.id)}
                      >
                        <Avatar author={member.author} avatar={member.avatar ?? null} />
                        <span className="hit-content">
                          <PostIdentity post={member} />
                          {group.replyIds.includes(member.id) && <small>返信元</small>}
                          {matched && parsed && parsed.ok && parsed.condition && (
                            <small className="match-label">条件に一致</small>
                          )}
                          {file && !file.name.startsWith("SPOILER_") && (
                            <img
                              className="vector-image"
                              loading="lazy"
                              src={api.attachment(
                                member.guildId,
                                member.channelId,
                                member.id,
                                file.id,
                              )}
                              alt={file.name}
                            />
                          )}
                          <span className="hit-snippet">{member.snippet}</span>
                          {(file ? [file] : member.files)?.map((f) => (
                            <small key={f.id} data-file={f.id}>
                              {f.name}
                            </small>
                          ))}
                        </span>
                        <ArrowRight size={15} className="hit-open" />
                      </button>
                    );
                  })}
                </article>
              ) : (
                <button
                  className="search-hit enter"
                  data-hit={hit.id}
                  key={hit.id}
                  type="button"
                  onClick={() => visit(hit)}
                >
                  <Avatar author={hit.author} avatar={hit.avatar ?? null} />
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
              ),
            )}
            {view.result.nextCursor && (
              <PageEdge
                key={view.result.nextCursor}
                viewport={list}
                active={view.mode === "results"}
                load={async () => {
                  const loaded = await nav.loadMore();
                  refresh();
                  return loaded;
                }}
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}
