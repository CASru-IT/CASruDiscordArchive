import { attachmentExtensions } from "@casru/archive";
import { type Guild, searchScope } from "@casru/scope";
import { type SearchCondition, type SearchPlace, satisfies } from "../domain/query.js";
import { RegexTimeoutError } from "../domain/regex.js";
import { validateSearchCondition } from "./query.js";
import type { SearchFailure, SearchPost, SearchScope } from "./search.js";

type Kind = "conversation" | "image";
type Space = { kind: Kind; profile: string; dimensions: number };
type Post = Omit<SearchPost, "source"> & { files: { id: string; name: string; size: number }[] };
type Ref = { post: Post; role: "primary" | "reply" | "image"; attachmentId?: string | undefined };
type Candidate = { id: string; refs: Ref[] };
export type VectorCriteria = {
  scope: SearchScope;
  kind: Kind;
  text: string;
  condition?: SearchCondition;
  order?: "relevance" | "oldest" | "newest";
  limit?: number;
};
export type VectorPorts = {
  erasureCount(): Promise<bigint>;
  guilds(): Promise<Guild[]>;
  model: {
    query(kind: Kind, text: string, signal?: AbortSignal): Promise<number[]>;
    profile(kind: Kind): string;
    dimensions(kind: Kind): number;
  };
  candidateIds(place: SearchPlace, space: Space): Promise<string[]>;
  candidates(
    place: SearchPlace,
    space: Space,
    ids: string[],
    primary?: string[],
  ): Promise<Candidate[]>;
  scores(
    space: Space,
    vector: number[],
    ids: string[],
    deadline: number,
    signal?: AbortSignal,
  ): Promise<Map<string, number>>;
};
export type VectorHit = {
  id: string;
  score: number;
  posts: Post[];
  matchedIds: string[];
  replyIds: string[];
  attachmentId?: string;
  at: Date;
};
type Result =
  { ok: true; hits: VectorHit[] } | SearchFailure | { ok: false; code: "invalid_query" };
type Ranked = { hit: VectorHit; primary: Set<string> };
function compare(a: Post, b: Post) {
  return (
    a.createdAt.getTime() - b.createdAt.getTime() ||
    a.id.length - b.id.length ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
function rank(
  unit: Candidate,
  place: SearchPlace,
  kind: Kind,
  condition: SearchCondition | undefined,
  score: number,
  deadline: number,
): Ranked | undefined {
  const { refs } = unit;
  if (
    !refs.length ||
    refs.some(({ post }) => post.guildId !== place.guildId || post.channelId !== place.channelId)
  )
    return;
  const attachmentId = kind === "image" ? refs[0]?.attachmentId : undefined;
  const primary = new Set(refs.filter((r) => r.role === "primary").map((r) => r.post.id));
  if (kind === "image") {
    if (
      refs.length !== 1 ||
      refs[0]?.role !== "image" ||
      !attachmentId ||
      !refs[0].post.files.some((f) => f.id === attachmentId)
    )
      return;
  } else if (!primary.size || refs.some((r) => r.role === "image")) return;
  const matchedIds = refs
    .filter(({ post }) => {
      if (!condition) return true;
      const files = post.files
        .filter((f) => !attachmentId || attachmentId === f.id)
        .map((f) => ({ ...f, extensions: attachmentExtensions(f.name) }));
      const createdAt = post.createdAt.toISOString();
      return satisfies(
        {
          id: post.id,
          author: post.author,
          createdAt,
          content: post.content,
          files,
          edited: post.edited,
          deleted: !!post.deletedAt,
        },
        condition,
        { deadline },
      );
    })
    .map(({ post }) => post.id);
  if (!matchedIds.length) return;
  const posts = refs.map((r) => r.post).sort(compare);
  const last = posts.at(-1);
  if (!last) return;
  return {
    primary,
    hit: {
      id: unit.id,
      posts,
      matchedIds,
      replyIds: refs.filter((r) => r.role === "reply").map((r) => r.post.id),
      ...(attachmentId ? { attachmentId } : {}),
      score,
      at: last.createdAt,
    },
  };
}
function overlap(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const id of a) if (b.has(id)) shared++;
  return shared * 2 > Math.max(a.size, b.size);
}
function include(chosen: Ranked[], row: Ranked, limit: number) {
  const { hit } = row;
  if (hit.attachmentId) {
    if (
      chosen.some(
        ({ hit: h }) => h.attachmentId === hit.attachmentId && h.posts[0]?.id === hit.posts[0]?.id,
      )
    )
      return;
  } else {
    // Compare with the original window only. Adding context must never extend the merge boundary.
    const match = chosen.find((other) => overlap(row.primary, other.primary));
    if (match) {
      const all = new Map([...match.hit.posts, ...hit.posts].map((p) => [p.id, p]));
      match.hit.posts = [...all.values()].sort(compare);
      for (const key of ["matchedIds", "replyIds"] as const) {
        const ids = new Set([...match.hit[key], ...hit[key]]);
        match.hit[key] = match.hit.posts.map((p) => p.id).filter((id) => ids.has(id));
      }
      if (hit.at > match.hit.at) match.hit.at = hit.at;
      return;
    }
  }
  if (chosen.length < limit) chosen.push(row);
}
function ordered(chosen: Ranked[], order: VectorCriteria["order"]) {
  const hits = chosen.map((r) => r.hit);
  if (order === "newest" || order === "oldest")
    hits.sort((a, b) => (order === "oldest" ? 1 : -1) * (a.at.getTime() - b.at.getTime()));
  return hits;
}
export async function vectorResults(
  ports: VectorPorts,
  criteria: VectorCriteria,
  signal?: AbortSignal,
): Promise<Result> {
  const { kind, scope, limit = 20, order = "relevance" } = criteria;
  if (
    !["conversation", "image"].includes(kind) ||
    typeof criteria.text !== "string" ||
    !criteria.text.trim() ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !["relevance", "oldest", "newest"].includes(order)
  )
    return { ok: false, code: "invalid_query" };
  const filter =
    criteria.condition === undefined ? undefined : validateSearchCondition(criteria.condition);
  if (filter && !filter.ok) return { ok: false, code: "invalid_condition", issues: filter.issues };
  try {
    const { places, unknown } = searchScope(await ports.guilds(), scope.selection, {
      includeThreads: scope.includeThreads,
    });
    if (unknown.length || !places.length)
      return {
        ok: false,
        code: "invalid_scope",
        reason: unknown.length ? "unknown" : "empty",
        unknown,
      };
    signal?.throwIfAborted();
    const model = ports.model;
    const space = { kind, profile: model.profile(kind), dimensions: model.dimensions(kind) };
    const query = await model.query(kind, criteria.text, signal);
    const chosen: Ranked[] = [];
    const deadline = Date.now() + 30000;
    const locations = new Map<string, SearchPlace>();
    for (const place of places) {
      signal?.throwIfAborted();
      for (const id of await ports.candidateIds(place, space)) locations.set(id, place);
      if (Date.now() > deadline) return { ok: false, code: "timeout" };
    }
    const ids = [...locations.keys()];
    if (!ids.length) return { ok: true, hits: [] };
    signal?.throwIfAborted();
    const scores = await ports.scores(space, query, ids, deadline, signal);
    signal?.throwIfAborted();
    // Verify missing scores first. A live but unscored generation makes the ranking unknown.
    const scoreOf = (id: string) => {
      const value = scores.get(id);
      return value !== undefined && Number.isFinite(value) ? value : Infinity;
    };
    ids.sort((a, b) => scoreOf(b) - scoreOf(a) || (a < b ? -1 : a > b ? 1 : 0));
    // Recheck against the archive after scoring. Only the selected groups outlive a batch.
    const before = await ports.erasureCount();
    // Most unfiltered searches fill the page immediately. Only hydrate the small first page.
    const firstBatch = filter ? 500 : limit * 2;
    for (let start = 0; start < ids.length; ) {
      const batch = ids.slice(start, start + (start === 0 ? firstBatch : 500));
      start += batch.length;
      const rows = new Map<string, Ranked>();
      const groups = new Map<SearchPlace, string[]>();
      for (const id of batch) {
        const place = locations.get(id);
        if (!place) continue;
        const subset = groups.get(place) ?? [];
        subset.push(id);
        groups.set(place, subset);
      }
      for (const [place, subset] of groups) {
        signal?.throwIfAborted();
        if (Date.now() > deadline) return { ok: false, code: "timeout" };
        const primary =
          chosen.length === limit
            ? chosen
                .filter(
                  ({ hit }) =>
                    hit.posts[0]?.guildId === place.guildId &&
                    hit.posts[0]?.channelId === place.channelId,
                )
                .flatMap((r) => [...r.primary])
            : undefined;
        if (primary?.length === 0) continue;
        for (const unit of await ports.candidates(place, space, subset, primary)) {
          if (locations.get(unit.id) !== place) continue;
          const score = scores.get(unit.id);
          if (score === undefined || !Number.isFinite(score))
            return { ok: false, code: "unavailable" };
          const row = rank(unit, place, kind, filter?.condition, score, deadline);
          if (row) rows.set(unit.id, row);
        }
      }
      for (const id of batch) {
        const row = rows.get(id);
        if (row) include(chosen, row, limit);
      }
      if (Date.now() > deadline) return { ok: false, code: "timeout" };
      if (kind === "image" && chosen.length === limit) break;
    }
    signal?.throwIfAborted();
    if ((await ports.erasureCount()) !== before) return { ok: false, code: "unavailable" };
    return { ok: true, hits: ordered(chosen, order) };
  } catch (e) {
    return {
      ok: false,
      code:
        e instanceof RegexTimeoutError ||
        (e instanceof Error && (e.name === "TimeoutError" || ("code" in e && e.code === "timeout")))
          ? "timeout"
          : "unavailable",
    };
  }
}
