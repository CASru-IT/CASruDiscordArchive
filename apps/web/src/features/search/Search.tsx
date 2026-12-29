import type { Channel, Guild } from "@casru/api-client";
import {
  ArrowLeft,
  AtSign,
  Ellipsis,
  Hash,
  ImageIcon,
  ListFilter,
  Search as Magnifier,
  MessagesSquare,
  X,
} from "lucide-react";
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../client";
import { CrossfadeText } from "../../components/CrossfadeText";
import { PageEdge } from "../../components/PageEdge";
import { SmoothHeight } from "../../components/SmoothHeight";
import { stopSwitch, switchView } from "../../components/switchView";
import { TextField } from "../../components/TextField";
import { AttachmentImage } from "../Attachments";
import { useBackfill } from "../backfill/Backfill";
import { Content } from "../Content";
import { useExport } from "../export/ExportContext";
import { Avatar, PostIdentity, VectorIcon } from "../PostIdentity";
import { buildSearchCriteria, searchAuthors, searchGateway } from "./gateway";
import { createSearchNavigation, describePlace } from "./navigation";
import { completionAt, parseSearchInput, searchIncludesThreads } from "./query";
import "./Search.css";

const SearchContent = memo(Content);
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
  const [candidateError, setCandidateError] = useState("");
  const [loadingAuthors, setLoadingAuthors] = useState(false);
  const [opening, setOpening] = useState(false);
  const awaitingFirst =
    opening && view.loading && view.result.kind === "idle" && view.mode === "results";
  const visible = view.mode === "results" && !awaitingFirst;
  // Refresh only index membership. Never resubmit a user's query on archive changes.
  const {
    progress: { version },
  } = useBackfill();
  const key =
    view.result.kind === "ok"
      ? Array.from(
          new Set(
            view.result.hits.flatMap((hit) => (hit.group?.members ?? [hit]).map((m) => m.id)),
          ),
        ).join(",")
      : "";
  const previousVersion = useRef(version);
  const [updated, setUpdated] = useState<{
    ids: Set<string>;
    marks: Awaited<ReturnType<typeof api.vectorMarks>>;
  }>();
  useEffect(() => {
    if (!key) {
      setUpdated(undefined);
      previousVersion.current = version;
      return;
    }
    if (previousVersion.current === version) return;
    let stopped = false;
    async function update() {
      const ids = key.split(",");
      const marks: Awaited<ReturnType<typeof api.vectorMarks>> = {};
      for (let i = 0; i < ids.length; i += 200) {
        Object.assign(marks, await api.vectorMarks(ids.slice(i, i + 200)));
        if (stopped) return;
      }
      previousVersion.current = version;
      setUpdated({ ids: new Set(ids), marks });
    }
    void update().catch(() => {
      if (!stopped) setUpdated({ ids: new Set(key.split(",")), marks: {} });
    });
    return () => {
      stopped = true;
    };
  }, [key, version]);
  const authorScope = useRef("");
  const list = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState(0);
  const memberFocus = useRef<string | undefined>(undefined);
  const pendingRestore = useRef<{ scrollTop: number; focusedHitId: string | null } | null>(null);
  const refresh = () => setView(nav.snapshot());
  useEffect(() => {
    nav.setGuilds(guilds);
    const current = nav.snapshot();
    if (current.candidates.open) nav.openCandidates(current.draft.query, cursor);
    setView(nav.snapshot());
  }, [guilds, nav, cursor]);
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
    includeThreads: view.draft.includeThreads && searchIncludesThreads(view.draft.query),
  });
  useLayoutEffect(() => {
    const input = view.draft.query;
    const match = /^from:(.*)$/i.exec(completionAt(input, cursor).fragment);
    if (!view.candidates.open || !match) {
      authorScope.current = "";
      setLoadingAuthors(false);
      setCandidateError("");
      return;
    }
    const controller = new AbortController();
    if (authorScope.current !== scopeKey) {
      nav.setAuthors([]);
      nav.openCandidates(input, cursor);
      setView(nav.snapshot());
      authorScope.current = scopeKey;
    }
    setCandidateError("");
    const scope = JSON.parse(scopeKey) as {
      selection: NonNullable<typeof view.draft.roots>;
      includeThreads: boolean;
    };
    setLoadingAuthors(!!scope.selection.length);
    if (!scope.selection.length) return;
    const timer = window.setTimeout(() => {
      void searchAuthors(scope.selection, scope.includeThreads, match[1] ?? "", controller.signal)
        .then((authors) => {
          if (controller.signal.aborted) return;
          const current = nav.snapshot();
          if (!current.candidates.open || current.draft.query !== input) return;
          setLoadingAuthors(false);
          nav.setAuthors(authors);
          nav.openCandidates(input, cursor);
          setView(nav.snapshot());
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setLoadingAuthors(false);
          nav.setAuthors([]);
          nav.openCandidates(input, cursor);
          setView(nav.snapshot());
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
  }, [nav, onUnauthorized, scopeKey, view.candidates.open, view.draft.query, cursor]);
  useEffect(() => () => nav.invalidateSession(), [nav]);
  useLayoutEffect(() => {
    if (removedId) {
      stopSwitch();
      nav.removeMessage(removedId.id);
      setView(nav.snapshot());
    }
  }, [nav, removedId]);
  const run = () => {
    pendingRestore.current = null;
    exporter.clearSearch();
    const first = view.mode !== "results" || awaitingFirst;
    setOpening(first);
    const task = nav.submit();
    // Superseding the visual transition must never discard a completed search.
    void task.then(refresh);
    const show = () => {
      if (list.current) list.current.scrollTop = 0;
      refresh();
    };
    if (!first) switchView("results", show);
    else show();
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
          ?.closest("[data-result]")
          ?.querySelector<HTMLButtonElement>(`[data-message="${CSS.escape(memberFocus.current)}"]`)
      : null;
    (member ?? target ?? searchInput.current)?.focus({ preventScroll: true });
  }, [view.mode]);
  const back = () =>
    switchView("search", () => {
      pendingRestore.current = nav.returnToResults();
      setView(nav.snapshot());
    });
  const searchStatus =
    view.loading && view.result.kind !== "ok" && !awaitingFirst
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
    searchInput.current?.focus({ preventScroll: true });
    if (view.mode === "results") switchView("search", refresh);
    else refresh();
  };
  const showingCandidates =
    view.candidates.open &&
    (view.candidates.items.length > 0 || loadingAuthors || !!candidateError);
  const [lastFilters, setLastFilters] = useState<typeof view.candidates.items>([]);
  const items = view.candidates.items;
  if (
    showingCandidates &&
    items.length &&
    items !== lastFilters &&
    items.every((item) => item.kind === "filter")
  )
    setLastFilters(items);
  if (
    lastFilters.length &&
    showingCandidates &&
    (!items.length || items.some((item) => item.kind !== "filter"))
  )
    setLastFilters([]);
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
  const channels = useMemo(
    () => new Map(guilds.flatMap((g) => g.nodes.map((n) => [n.id, n.name] as const))),
    [guilds],
  );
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
  const moved = useRef(false);
  const suggest = (field: HTMLInputElement) => {
    const pos = field.selectionStart ?? field.value.length;
    moved.current = false;
    setCursor(pos);
    nav.openCandidates(field.value, pos);
    refresh();
  };
  const completeCandidate = (index?: number) => {
    const pos = nav.selectCandidate(index);
    const next = nav.snapshot().draft.query;
    moved.current = false;
    if (pos && next[pos - 1] === ":") nav.openCandidates(next, pos);
    refresh();
    const field = searchInput.current;
    field?.focus({ preventScroll: true });
    if (pos !== undefined) {
      setCursor(pos);
      requestAnimationFrame(() => {
        if (field?.value === next) field.setSelectionRange(pos, pos);
      });
    }
  };
  useLayoutEffect(() => {
    if (showingCandidates)
      document
        .getElementById("search-candidate-" + view.candidates.activeIndex)
        ?.scrollIntoView({ block: "nearest" });
  }, [showingCandidates, view.candidates.activeIndex]);
  const enterCompletes = () => {
    if (moved.current) return true;
    const { fragment } = completionAt(input, cursor);
    const item = view.candidates.items[view.candidates.activeIndex];
    if (!fragment || !item) return false;
    if (item.kind !== "author" && fragment.includes(":") && !view.validationError) return false;
    if (item.kind === "filter")
      return /^[a-z]/i.test(fragment) && item.label.toLowerCase() !== fragment.toLowerCase();
    return item.kind === "author" || /^in:/i.test(fragment);
  };
  const canReturn = view.canReturn && view.mode === "conversation";
  return (
    <div className="search-panel">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          nav.closeCandidates();
          run();
        }}
      >
        <TextField
          ref={searchInput}
          label="投稿を検索"
          aria-description={`検索範囲 ${activeRoots.length}件 ${activeRoots.map((r) => (r.nodeId ? (describePlace(guilds, r.guildId, r.nodeId)?.breadcrumb ?? r.nodeId) : guilds.find((g) => g.id === r.guildId)?.name)).join("、")}`}
          placeholder="投稿を検索　Ctrl + Space で候補"
          aria-autocomplete="list"
          onBlur={() => {
            nav.closeCandidates();
            refresh();
          }}
          autoComplete="off"
          reserveHint
          error={showingCandidates ? "" : (view.validationError ?? "")}
          value={view.draft.query}
          role="combobox"
          aria-expanded={showingCandidates}
          aria-controls="search-candidates"
          aria-activedescendant={
            view.candidates.open && view.candidates.items.length
              ? `search-candidate-${view.candidates.activeIndex}`
              : undefined
          }
          onClick={(e) => suggest(e.currentTarget)}
          onChange={(e) => {
            nav.updateDraft({ query: e.currentTarget.value });
            suggest(e.currentTarget);
          }}
          onKeyUp={(e) => {
            if (
              !e.nativeEvent.isComposing &&
              ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
            )
              suggest(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const field = e.currentTarget;
            const pos = field.selectionStart;
            if (
              pos !== null &&
              pos === field.selectionEnd &&
              input[pos] === '"' &&
              (e.key === '"' || (e.key === "Tab" && !e.shiftKey)) &&
              /^(semantic|image):"/i.test(completionAt(input, pos).fragment) &&
              !input.slice(0, pos).endsWith("\\")
            ) {
              e.preventDefault();
              field.setSelectionRange(pos + 1, pos + 1);
              suggest(field);
              return;
            }
            if (
              (e.key === "ArrowDown" && !showingCandidates) ||
              (e.ctrlKey && e.code === "Space")
            ) {
              e.preventDefault();
              suggest(e.currentTarget);
              return;
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              moved.current = true;
              nav.moveCandidate(e.key === "ArrowDown" ? 1 : -1);
              refresh();
            } else if (
              ((e.key === "Enter" && enterCompletes()) || (e.key === "Tab" && !e.shiftKey)) &&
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
        {awaitingFirst && (
          <span className="search-progress" role="status">
            <span className="sr-only">検索中…</span>
          </span>
        )}
        <button type="submit" aria-label="検索" title="検索">
          <Magnifier size={16} />
        </button>
        <div
          id="search-candidates"
          role="listbox"
          aria-label="検索候補"
          className="search-candidates"
          onTransitionEnd={(e) => {
            if (e.target === e.currentTarget && !showingCandidates && lastFilters.length)
              setLastFilters([]);
          }}
          data-open={showingCandidates}
          inert={!showingCandidates}
          aria-hidden={!showingCandidates}
        >
          <SmoothHeight>
            {(!showingCandidates && !items.length ? lastFilters : items).map((item, i) => (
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
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => completeCandidate(i)}
                >
                  {item.kind === "filter" ? (
                    item.label === "semantic:" ? (
                      <MessagesSquare size={15} />
                    ) : item.label === "image:" ? (
                      <ImageIcon size={15} />
                    ) : (
                      <ListFilter size={15} />
                    )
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
            {loadingAuthors && !view.candidates.items.length && (
              <p className="candidate-wait enter" role="status">
                <AtSign size={15} />
                投稿者を検索中…
              </p>
            )}
            <p role="status">
              <CrossfadeText>{candidateError}</CrossfadeText>
            </p>
          </SmoothHeight>
          <div className="candidate-help" aria-hidden="true">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> 移動
            </span>
            <span>
              <kbd>Tab</kbd> 補完
            </span>
            <span>
              <kbd>Esc</kbd> 閉じる
            </span>
          </div>
        </div>
      </form>
      <div className="search-tools">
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
        data-search-pending={view.loading && view.result.kind === "idle"}
        data-open={visible}
        data-opening={opening}
        onTransitionEnd={(e) => {
          if (e.currentTarget === e.target && e.propertyName === "opacity" && visible)
            setOpening(false);
        }}
        inert={!visible}
        aria-hidden={!visible}
      >
        <div className="results-title">
          <h3>検索結果 {count && <CrossfadeText>{count}</CrossfadeText>}</h3>
          {view.result.kind === "ok" && view.exportScope && (
            <button
              type="button"
              className="export-results"
              disabled={view.loading || exporter.snapshot().pending}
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
            {view.result.hits.map((hit, index, hits) => {
              const previous = hits[index - 1];
              const group = hit.group;
              const members = group?.members ?? [hit];
              const last = previous?.group?.members.at(-1) ?? previous;
              return (
                <div key={hit.id} data-result={group ? hit.id : undefined} className="result-run">
                  {members.map((original, i) => {
                    const member = updated?.ids.has(original.id)
                      ? { ...original, vectorMark: updated.marks[original.id] }
                      : original;
                    const before = i === 0 ? last : members[i - 1];
                    const changedPlace =
                      !before ||
                      before.guildId !== member.guildId ||
                      before.channelId !== member.channelId;
                    const skipped =
                      before && before.id !== member.id && !member.neighbors?.includes(before.id);
                    const path =
                      member.channelId === hit.channelId
                        ? hit.place?.breadcrumb
                        : describePlace(guilds, member.guildId, member.channelId)?.breadcrumb;
                    const reply = group?.replyIds.includes(member.id);
                    const matched =
                      group?.matchedIds.includes(member.id) &&
                      parsed &&
                      parsed.ok &&
                      parsed.condition;
                    const files = group?.attachmentId
                      ? member.files?.filter((f) => f.id === group.attachmentId)
                      : member.files;
                    return (
                      <Fragment key={member.id}>
                        {changedPlace ? (
                          <div className="result-place">
                            <Hash size={13} />
                            {path ?? member.channelId}
                          </div>
                        ) : (
                          skipped && (
                            <div className="result-gap" role="img" aria-label="途中の投稿を省略">
                              <Ellipsis size={18} aria-hidden="true" />
                            </div>
                          )
                        )}
                        <button
                          type="button"
                          className="search-hit"
                          data-hit={i === 0 ? hit.id : undefined}
                          data-message={member.id}
                          onClick={() => visit(hit, group ? member.id : undefined)}
                        >
                          <Avatar author={member.author} avatar={member.avatar ?? null} />
                          <span className="post">
                            <span className="result-meta">
                              <PostIdentity post={member} />
                              {reply && <small>返信元</small>}
                              {matched && <small className="match-label">条件に一致</small>}
                            </span>
                            {member.snippet && (
                              <span className="hit-snippet">
                                <SearchContent
                                  text={member.snippet}
                                  channels={channels}
                                  searchTerm={term}
                                />
                              </span>
                            )}
                            {files?.length ? (
                              <span className="attachments">
                                {files.map((file) => (
                                  <span className="result-file" key={file.id} data-file={file.id}>
                                    {!file.name.startsWith("SPOILER_") &&
                                      /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(file.name) && (
                                        <span className="media">
                                          <AttachmentImage
                                            src={api.attachment(
                                              member.guildId,
                                              member.channelId,
                                              member.id,
                                              file.id,
                                            )}
                                            name={file.name}
                                          />
                                          {member.vectorMark?.images.includes(file.id) && (
                                            <VectorIcon image />
                                          )}
                                        </span>
                                      )}
                                    <small>
                                      {file.name}
                                      {file.name.startsWith("SPOILER_") &&
                                        member.vectorMark?.images.includes(file.id) && (
                                          <VectorIcon image />
                                        )}
                                    </small>
                                  </span>
                                ))}
                              </span>
                            ) : null}
                            <span className="result-origin">{path}</span>
                          </span>
                        </button>
                      </Fragment>
                    );
                  })}
                </div>
              );
            })}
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
